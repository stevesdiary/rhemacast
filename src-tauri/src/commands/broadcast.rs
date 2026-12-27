#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

use std::sync::Mutex;

use serde::Serialize;
use tauri::http::HeaderMap;
use tauri::ipc::{InvokeBody, Request};
use tauri::State;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use rhema_broadcast::ndi::{NdiRuntime, NdiSessionInfo, NdiStartRequest};

/// Map `output_id` to its Tauri window label (`broadcast-{id}`).
///
/// Output ids are caller-supplied and end up in the window label and URL, so
/// they are restricted to a safe charset. The capability files grant
/// permissions to `broadcast-*`, which covers every label produced here.
fn window_label(output_id: &str) -> Result<String, String> {
    let valid = !output_id.is_empty()
        && output_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !valid {
        return Err(format!("invalid broadcast output id: {output_id:?}"));
    }
    Ok(format!("broadcast-{output_id}"))
}

/// Map `output_id` to broadcast-output.html URL with query param.
fn window_url(output_id: &str) -> String {
    format!("broadcast-output.html?output={output_id}")
}

#[derive(Serialize)]
pub struct MonitorInfo {
    pub name: String,
    pub width: u32,
    pub height: u32,
}

#[tauri::command]
pub fn list_monitors(app: tauri::AppHandle) -> Result<Vec<MonitorInfo>, String> {
    let monitors = app.available_monitors().map_err(|e| {
        log::error!("list_monitors: available_monitors failed: {e}");
        e.to_string()
    })?;
    log::info!("list_monitors: {} monitor(s) detected", monitors.len());
    Ok(monitors
        .iter()
        .map(|m| {
            let size = m.size();
            MonitorInfo {
                name: m.name().cloned().unwrap_or_else(|| "Unknown".to_string()),
                width: size.width,
                height: size.height,
            }
        })
        .collect())
}

/// Ensure the broadcast window for a given output exists (creates hidden if not).
///
/// Async on purpose: on Windows, building a webview window from a synchronous
/// command deadlocks — the command blocks the thread the window creation
/// needs to dispatch to, and `build()` never returns.
#[tauri::command]
pub async fn ensure_broadcast_window(
    app: tauri::AppHandle,
    output_id: String,
    title: Option<String>,
) -> Result<(), String> {
    let label = window_label(&output_id)?;
    if app.get_webview_window(&label).is_some() {
        return Ok(());
    }
    WebviewWindowBuilder::new(
        &app,
        &label,
        WebviewUrl::App(window_url(&output_id).into()),
    )
    .title(title.unwrap_or_else(|| "Rhema Output".to_string()))
    .inner_size(1920.0, 1080.0)
    .visible(false)
    .skip_taskbar(true)
    .focused(false)
    .build()
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// A point on a screen with the given scale, in the units that put a window
/// there. macOS lays screens out in logical points, but a window converts
/// physical values by the scale of the screen it is on now, not the one it is
/// going to: from a Retina laptop to a TV, that halves them.
fn screen_position(x: i32, y: i32, scale: f64) -> tauri::Position {
    let position = tauri::PhysicalPosition { x, y };
    if cfg!(target_os = "macos") {
        position.to_logical::<f64>(scale).into()
    } else {
        position.into()
    }
}

/// A size on a screen with the given scale — see [`screen_position`].
fn screen_size(width: u32, height: u32, scale: f64) -> tauri::Size {
    let size = tauri::PhysicalSize { width, height };
    if cfg!(target_os = "macos") {
        size.to_logical::<f64>(scale).into()
    } else {
        size.into()
    }
}

/// Async on purpose — see [`ensure_broadcast_window`]: sync window creation
/// deadlocks on Windows.
#[tauri::command]
pub async fn open_broadcast_window(
    app: tauri::AppHandle,
    output_id: String,
    monitor_index: usize,
    title: Option<String>,
) -> Result<(), String> {
    log::info!("open_broadcast_window: output={output_id}, monitor_index={monitor_index}");
    let label = window_label(&output_id)?;
    let main_had_focus = app
        .get_webview_window("main")
        .filter(|main| main.is_focused().unwrap_or(false));
    let monitors = app.available_monitors().map_err(|e| {
        log::error!("open_broadcast_window: available_monitors failed: {e}");
        e.to_string()
    })?;
    let monitor = monitors.get(monitor_index).ok_or_else(|| {
        let msg = format!(
            "Monitor index {monitor_index} out of range ({} available)",
            monitors.len()
        );
        log::error!("open_broadcast_window: {msg}");
        msg
    })?;

    let pos = monitor.position();
    let size = monitor.size();
    let scale = monitor.scale_factor();
    log::info!(
        "open_broadcast_window: target monitor pos=({},{}) size={}x{} scale={}",
        pos.x,
        pos.y,
        size.width,
        size.height,
        scale
    );

    // Reuse the window if it already exists (e.g. hidden for NDI), otherwise
    // create it hidden and without geometry: the builder's position/inner_size
    // take logical pixels, so passing the monitor's physical values gets
    // re-multiplied by the scale factor on scaled displays (Windows commonly
    // runs 125-150%), pushing the window off the target monitor. Physical
    // setters after the fact are unambiguous on both paths.
    let window = if let Some(window) = app.get_webview_window(&label) {
        log::info!("open_broadcast_window: reusing existing window '{label}'");
        window
    } else {
        log::info!("open_broadcast_window: creating window '{label}'");
        WebviewWindowBuilder::new(
            &app,
            &label,
            WebviewUrl::App(window_url(&output_id).into()),
        )
        .title(title.unwrap_or_else(|| "Rhema Output".to_string()))
        .visible(false)
        .decorations(true)
        .always_on_top(false)
        .skip_taskbar(false)
        .focused(false)
        .decorations(false)
        .minimizable(false)
        .build()
        .map_err(|e| {
            log::error!("open_broadcast_window: window build failed: {e}");
            e.to_string()
        })?
    };

    // Windows ignores a request for full screen from a window that already has
    // it, so one moving between screens has to leave it first.
    if cfg!(not(target_os = "macos")) && window.is_fullscreen().unwrap_or(false) {
        let _ = window.set_fullscreen(false);
    }
    window
        .set_position(screen_position(pos.x, pos.y, scale))
        .map_err(|e| {
            log::error!("open_broadcast_window: set_position failed: {e}");
            e.to_string()
        })?;
    window
        .set_size(screen_size(size.width, size.height, scale))
        .map_err(|e| {
            log::error!("open_broadcast_window: set_size failed: {e}");
            e.to_string()
        })?;
    // A window created hidden for NDI has skip_taskbar(true); make sure the
    // visible projector is reachable from the taskbar either way.
    let _ = window.set_skip_taskbar(false);
    window.show().map_err(|e| {
        log::error!("open_broadcast_window: show failed: {e}");
        e.to_string()
    })?;
    // Applied once the window is visible on its target screen. On the
    // operator's own screen the output must not trap them: an ordinary window
    // with close, minimise and resize. Any other screen is the audience's and
    // shows nothing but the picture, with no Dock or taskbar.
    let on_operator_screen = app
        .get_webview_window("main")
        .and_then(|main| main.current_monitor().ok().flatten())
        .is_some_and(|m| m.position() == pos);
    let arranged = if on_operator_screen {
        window
            .set_fullscreen(false)
            .and_then(|()| window.set_always_on_top(false))
            .and_then(|()| window.set_decorations(true))
            .and_then(|()| window.set_resizable(true))
            .and_then(|()| window.set_minimizable(true))
            .and_then(|()| window.set_closable(true))
            .and_then(|()| {
                window.set_size(screen_size(
                    size.width * 3 / 5,
                    size.height * 3 / 5,
                    scale,
                ))
            })
            .and_then(|()| {
                window.set_position(screen_position(
                    pos.x + size.width.cast_signed() / 5,
                    pos.y + size.height.cast_signed() / 5,
                    scale,
                ))
            })
    } else {
        // Full screen is set here, after the move, so Windows applies it to
        // this screen; on top keeps its taskbar underneath.
        window
            .set_decorations(false)
            .and_then(|()| window.set_fullscreen(true))
            .and_then(|()| window.set_always_on_top(cfg!(not(target_os = "macos"))))
    };
    if let Err(e) = arranged {
        log::error!("open_broadcast_window: arranging the window failed: {e}");
    }
    // The audience's screen can open by itself mid-service, so it must not take
    // the keyboard from the controls.
    if on_operator_screen {
        let _ = window.set_focus();
    } else if let Some(main) = main_had_focus {
        let _ = main.set_focus();
    }
    log::info!("open_broadcast_window: '{label}' shown at ({},{}) {}x{}", pos.x, pos.y, size.width, size.height);

    Ok(())
}

/// The operator can close an output window from its title bar. Keep NDI's
/// render window alive, and tell the main window when an output has gone.
pub fn handle_output_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    let Some(output_id) = window.label().strip_prefix("broadcast-") else {
        return;
    };
    match event {
        tauri::WindowEvent::CloseRequested { api, .. } => {
            let ndi_active = window
                .state::<Mutex<NdiRuntime>>()
                .lock()
                .is_ok_and(|runtime| runtime.is_active(output_id));
            if ndi_active {
                api.prevent_close();
                let _ = window.hide();
            }
        }
        tauri::WindowEvent::Destroyed => {
            let _ = window.emit_to("main", "broadcast:output-closed", output_id);
        }
        _ => {}
    }
}

/// Async on purpose — `Window::hide`/`close` also round-trip through the
/// main thread and can deadlock in a sync command on Windows.
#[tauri::command]
pub async fn close_broadcast_window(
    app: tauri::AppHandle,
    output_id: String,
    runtime: State<'_, Mutex<NdiRuntime>>,
) -> Result<(), String> {
    let label = window_label(&output_id)?;
    if let Some(window) = app.get_webview_window(&label) {
        let ndi_active = runtime
            .lock()
            .map_err(|e| e.to_string())?
            .is_active(&output_id);
        if ndi_active {
            log::info!("close_broadcast_window: NDI active for '{output_id}', hiding window instead of closing");
            window.hide().map_err(|e| {
                log::error!("close_broadcast_window: hide failed: {e}");
                e.to_string()
            })?;
        } else {
            log::info!("close_broadcast_window: closing '{output_id}' window");
            window.close().map_err(|e| {
                log::error!("close_broadcast_window: close failed: {e}");
                e.to_string()
            })?;
        }
    } else {
        log::info!("close_broadcast_window: no '{output_id}' window to close");
    }
    Ok(())
}

#[tauri::command]
pub fn start_ndi(
    output_id: String,
    runtime: State<'_, Mutex<NdiRuntime>>,
    request: NdiStartRequest,
) -> Result<NdiSessionInfo, String> {
    let mut runtime = runtime.lock().map_err(|e| e.to_string())?;
    runtime.start(output_id, request).map_err(|e| {
        log::error!("start_ndi failed: {e}");
        e.to_string()
    })
}

#[tauri::command]
pub fn stop_ndi(output_id: String, runtime: State<'_, Mutex<NdiRuntime>>) -> Result<(), String> {
    let mut runtime = runtime.lock().map_err(|e| e.to_string())?;
    runtime.stop(&output_id);
    Ok(())
}

#[derive(Serialize)]
pub struct NdiStatusResponse {
    pub active: bool,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

#[tauri::command]
pub fn get_ndi_status(
    output_id: String,
    runtime: State<'_, Mutex<NdiRuntime>>,
) -> Result<Option<NdiStatusResponse>, String> {
    let runtime = runtime.lock().map_err(|e| e.to_string())?;
    match runtime.current_info(&output_id) {
        Some(info) => Ok(Some(NdiStatusResponse {
            active: true,
            width: info.width,
            height: info.height,
            fps: info.fps,
        })),
        None => Ok(None),
    }
}

/// Which output a raw RGBA frame is for, and its size. Sent as headers so the
/// body can be the pixels themselves.
fn parse_frame_headers(headers: &HeaderMap) -> Result<(String, u32, u32), String> {
    let text = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| format!("missing header {name}"))
    };
    let number = |name: &str| {
        text(name)?
            .parse::<u32>()
            .map_err(|_| format!("header {name} is not a number"))
    };
    let output_id = text("x-output-id")?;
    window_label(output_id)?;
    Ok((output_id.to_string(), number("x-width")?, number("x-height")?))
}

/// Async so the conversion and send stay off the main thread.
#[tauri::command]
pub async fn push_ndi_frame(
    request: Request<'_>,
    runtime: State<'_, Mutex<NdiRuntime>>,
) -> Result<(), String> {
    let (output_id, width, height) = parse_frame_headers(request.headers())?;
    let InvokeBody::Raw(rgba) = request.body() else {
        return Err("expected a raw frame body".to_string());
    };
    let mut runtime = runtime.lock().map_err(|e| e.to_string())?;
    runtime
        .send_frame_rgba(&output_id, width, height, rgba)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{parse_frame_headers, window_label};
    use tauri::http::{HeaderMap, HeaderValue};

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        pairs
            .iter()
            .map(|(k, v)| (k.parse().unwrap(), HeaderValue::from_str(v).unwrap()))
            .collect()
    }

    #[test]
    fn frame_headers_parse() {
        let ok = headers(&[("x-output-id", "main"), ("x-width", "1280"), ("x-height", "720")]);
        assert_eq!(parse_frame_headers(&ok).unwrap(), ("main".to_string(), 1280, 720));
    }

    #[test]
    fn frame_headers_reject_bad_input() {
        let missing = headers(&[("x-output-id", "main"), ("x-width", "1280")]);
        assert!(parse_frame_headers(&missing).is_err());
        let not_a_number = headers(&[("x-output-id", "main"), ("x-width", "wide"), ("x-height", "720")]);
        assert!(parse_frame_headers(&not_a_number).is_err());
        let bad_id = headers(&[("x-output-id", "a/b"), ("x-width", "1"), ("x-height", "1")]);
        assert!(parse_frame_headers(&bad_id).is_err());
    }

    #[test]
    fn window_label_formats_valid_ids() {
        assert_eq!(window_label("main").unwrap(), "broadcast-main");
        assert_eq!(
            window_label("3f2a9c10-4b7e-4d2a-9c51-8e6f0a1b2c3d").unwrap(),
            "broadcast-3f2a9c10-4b7e-4d2a-9c51-8e6f0a1b2c3d"
        );
        assert_eq!(window_label("out_2").unwrap(), "broadcast-out_2");
    }

    #[test]
    fn window_label_rejects_unsafe_ids() {
        assert!(window_label("").is_err());
        assert!(window_label("has space").is_err());
        assert!(window_label("dot.dot").is_err());
        assert!(window_label("query?x=1").is_err());
        assert!(window_label("slash/id").is_err());
    }
}
