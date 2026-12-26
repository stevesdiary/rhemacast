use std::path::Path;

use tauri::{AppHandle, Manager};

/// Extensions the Media tab can play. Mirrors `MEDIA_EXTENSIONS` in
/// `src/lib/media-kind.ts`.
const ALLOWED: &[&str] = &[
    "mp4", "mov", "mp3", "m4a", "wav", "jpg", "jpeg", "png", "gif", "webp",
];

fn is_allowed_media(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| ALLOWED.iter().any(|a| e.eq_ignore_ascii_case(a)))
}

/// Let the webview load exactly these picked files over the asset protocol.
/// Returns the paths that are not there to load. Only media extensions are
/// ever allowed, so a compromised page cannot open up arbitrary files.
///
/// Off the main thread: checking a file on a stalled network drive can hang.
#[tauri::command]
pub async fn allow_media_files(app: AppHandle, paths: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let scope = app.asset_protocol_scope();
        let mut missing = Vec::new();
        for path in paths {
            let file = Path::new(&path);
            if !is_allowed_media(file) {
                log::warn!("allow_media_files: refused a file that is not a media type");
                continue;
            }
            if !file.is_file() {
                missing.push(path);
                continue;
            }
            scope.allow_file(file).map_err(|e| e.to_string())?;
        }
        Ok(missing)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsupported_extension() {
        assert!(is_allowed_media(Path::new("/m/a.mp4")));
        assert!(is_allowed_media(Path::new("/m/B #1.JPEG")));
        assert!(!is_allowed_media(Path::new("/m/a.mkv")));
        assert!(!is_allowed_media(Path::new("/Users/x/.ssh/id_rsa")));
        assert!(!is_allowed_media(Path::new("/m/mp4")));
    }
}
