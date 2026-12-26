#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

use std::sync::Mutex;

use serde::Serialize;
use tauri::http::HeaderMap;
use tauri::ipc::{InvokeBody, Request};
use tauri::State;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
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
    log::info!(
        "open_broadcast_window: target monitor pos=({},{}) size={}x{} scale={}",
        pos.x,
        pos.y,
        size.width,
        size.height,
        monitor.scale_factor()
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
        let builder = WebviewWindowBuilder::new(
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
        .minimizable(false);
        // macOS native full screen removes the Dock altogether; it gets the
        // "simple" kind after `show`, below.
        #[cfg(not(target_os = "macos"))]
        let builder = builder.fullscreen(true);
        builder.build()
        .map_err(|e| {
            log::error!("open_broadcast_window: window build failed: {e}");
            e.to_string()
        })?
    };

    window
        .set_position(tauri::Position::Physical(tauri::PhysicalPosition {
            x: pos.x,
            y: pos.y,
        }))
        .map_err(|e| {
            log::error!("open_broadcast_window: set_position failed: {e}");
            e.to_string()
        })?;
    window
        .set_size(tauri::Size::Physical(tauri::PhysicalSize {
            width: size.width,
            height: size.height,
        }))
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
    // Full screen is applied once the window is visible on its target screen.
    // A screen the audience sees must never show the Dock or taskbar.
    let on_operator_screen = app
        .get_webview_window("main")
        .and_then(|main| main.current_monitor().ok().flatten())
        .is_some_and(|m| m.position() == pos);
    // On the operator's own screen the Dock and menu bar come back on hover.
    #[cfg(target_os = "macos")]
    {
        let result = if on_operator_screen {
            window.set_simple_fullscreen(true)
        } else {
            window.set_fullscreen(true)
        };
        if let Err(e) = result {
            log::error!("open_broadcast_window: full screen failed: {e}");
        }
    }
    // The builder went full screen before the window was moved, so Windows can
    // leave the taskbar over it. Apply it again where the window now is, and
    // stay on top of the taskbar on a screen the operator is not working on.
    #[cfg(not(target_os = "macos"))]
    {
        let result = window
            .set_fullscreen(false)
            .and_then(|()| window.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x: pos.x, y: pos.y })))
            .and_then(|()| window.set_fullscreen(true))
            .and_then(|()| window.set_always_on_top(!on_operator_screen));
        if let Err(e) = result {
            log::error!("open_broadcast_window: full screen failed: {e}");
        }
    }
    let _ = window.set_focus();
    log::info!("open_broadcast_window: '{label}' shown at ({},{}) {}x{}", pos.x, pos.y, size.width, size.height);

    Ok(())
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
        // Gives the Dock and menu bar back their usual behaviour.
        #[cfg(target_os = "macos")]
        let _ = window.set_simple_fullscreen(false);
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
