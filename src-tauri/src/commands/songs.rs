#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

use crate::state::AppState;
use rhema_songs::{
    load_videopsalm_source, ImportDecisions, ImportPreview, ImportReport, SearchSongRow, Song,
    SongSection, SongWithSections,
};

#[tauri::command]
pub fn create_song(
    state: State<'_, Mutex<AppState>>,
    song: Song,
    sections: Vec<SongSection>,
) -> Result<SongWithSections, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .songs_db
        .as_ref()
        .ok_or_else(|| "Songs database not loaded".to_string())?;
    db.create_song(&song, &sections).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_song(
    state: State<'_, Mutex<AppState>>,
    song: Song,
    sections: Vec<SongSection>,
) -> Result<SongWithSections, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .songs_db
        .as_ref()
        .ok_or_else(|| "Songs database not loaded".to_string())?;
    db.update_song(&song, &sections).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_section_lyrics(
    state: State<'_, Mutex<AppState>>,
    section_id: i64,
    lyrics: String,
) -> Result<(), String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .songs_db
        .as_ref()
        .ok_or_else(|| "Songs database not loaded".to_string())?;
    db.update_section_lyrics(section_id, &lyrics).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_songs(
    state: State<'_, Mutex<AppState>>,
) -> Result<Vec<Song>, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .songs_db
        .as_ref()
        .ok_or_else(|| "Songs database not loaded".to_string())?;
    db.list_songs().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_song(
    state: State<'_, Mutex<AppState>>,
    song_id: i64,
) -> Result<Option<SongWithSections>, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .songs_db
        .as_ref()
        .ok_or_else(|| "Songs database not loaded".to_string())?;
    db.get_song(song_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn search_songs(
    state: State<'_, Mutex<AppState>>,
    query: String,
    limit: usize,
) -> Result<Vec<SearchSongRow>, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .songs_db
        .as_ref()
        .ok_or_else(|| "Songs database not loaded".to_string())?;
    db.search_songs(&query, limit).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn search_songs_by_title(
    state: State<'_, Mutex<AppState>>,
    query: String,
    limit: usize,
) -> Result<Vec<Song>, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .songs_db
        .as_ref()
        .ok_or_else(|| "Songs database not loaded".to_string())?;
    db.search_songs_by_title(&query, limit).map_err(|e| e.to_string())
}

/// Read a VideoPsalm file and report what importing it would do. Writes nothing.
#[tauri::command]
pub fn preview_song_import(
    state: State<'_, Mutex<AppState>>,
    path: String,
) -> Result<ImportPreview, String> {
    let source = load_videopsalm_source(std::path::Path::new(&path)).map_err(|e| e.to_string())?;
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .songs_db
        .as_ref()
        .ok_or_else(|| "Songs database not loaded".to_string())?;
    db.preview_videopsalm_import(&source).map_err(|e| e.to_string())
}

/// Import the file. A backup of the songs database is written first; songs that
/// would be overwritten need `decisions.confirm_apply`.
#[tauri::command]
pub fn run_song_import(
    app: AppHandle,
    state: State<'_, Mutex<AppState>>,
    path: String,
    decisions: ImportDecisions,
) -> Result<ImportReport, String> {
    let source = load_videopsalm_source(std::path::Path::new(&path)).map_err(|e| e.to_string())?;
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .songs_db
        .as_ref()
        .ok_or_else(|| "Songs database not loaded".to_string())?;

    // Refuse before touching anything when an overwrite is not confirmed.
    let preview = db.preview_videopsalm_import(&source).map_err(|e| e.to_string())?;
    let overwrites = db
        .count_videopsalm_overwrites(&source, &decisions)
        .map_err(|e| e.to_string())?;
    if overwrites > 0 && !decisions.confirm_apply {
        return Err(format!(
            "{overwrites} song(s) already in Rhema would be overwritten. Please confirm first."
        ));
    }
    if preview.new_count + preview.changed_count + preview.edited_in_rhema_count == 0 {
        return db
            .apply_videopsalm_import(&source, &decisions, &mut |_, _| {})
            .map_err(|e| e.to_string());
    }

    let backup = db.backup_beside().map_err(|e| format!("Could not back up your songs, so nothing was imported: {e}"))?;
    let mut report = db
        .apply_videopsalm_import(&source, &decisions, &mut |done, total| {
            if done % 10 == 0 || done == total {
                let _ = app.emit("song-import-progress", serde_json::json!({ "done": done, "total": total }));
            }
        })
        .map_err(|e| e.to_string())?;
    report.backup_path = Some(backup.display().to_string());
    Ok(report)
}
