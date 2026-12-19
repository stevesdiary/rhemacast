#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

//! Song detection on the live transcript.
//!
//! The matching and refresh logic lives in [`SongDetectionState`] and takes a
//! plain `&SongsDb`, so it is tested without a running app. `run_song_detection`
//! is the thin wrapper the transcript worker calls.

use std::sync::Mutex;

use rhema_songs::{SongHit, SongIndex, SongTracker, SongsDb, TranscriptWindow};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::events::EVENT_SONG_DETECTIONS;
use crate::state::AppState;

/// How often the library stamp is re-checked.
const STAMP_CHECK_MS: u64 = 5_000;
/// Words of recent transcript the matcher looks at (about three or four sung lines).
const WINDOW_WORDS: usize = 60;
/// Fewer words than this is too little to call a song.
const MIN_CONTEXT_WORDS: usize = 6;

/// What the frontend receives for each suggested song.
#[derive(Clone, Debug, Serialize)]
pub struct SongDetectionPayload {
    pub song_id: i64,
    pub title: String,
    pub author: Option<String>,
    pub confidence: f32,
    /// Always "direct": songs below 75% are ignored, not shown as a weaker match.
    pub source: String,
    pub matched_line: String,
    pub section_label: String,
    pub transcript_snippet: String,
    pub sounded_sung: bool,
}

impl From<&SongHit> for SongDetectionPayload {
    fn from(h: &SongHit) -> Self {
        Self {
            song_id: h.song_id,
            title: h.title.clone(),
            author: h.author.clone(),
            confidence: h.confidence,
            // Only matches of at least 75% are ever sent, so every song is "direct".
            source: "direct".to_string(),
            matched_line: h.matched_line.clone(),
            section_label: h.section_label.clone(),
            transcript_snippet: h.transcript_snippet.clone(),
            sounded_sung: h.sounded_sung,
        }
    }
}

pub struct SongDetectionState {
    index: SongIndex,
    stamp: Option<String>,
    last_check_ms: Option<u64>,
    window: TranscriptWindow,
    tracker: SongTracker,
}

impl SongDetectionState {
    pub fn new() -> Self {
        Self {
            index: SongIndex::empty(),
            stamp: None,
            last_check_ms: None,
            window: TranscriptWindow::new(WINDOW_WORDS),
            tracker: SongTracker::new(),
        }
    }

    /// Rebuild the index if the library changed. Checked at most every 5 s unless `force`.
    pub fn refresh_index(&mut self, db: &SongsDb, now_ms: u64, force: bool) {
        if !force {
            if let Some(last) = self.last_check_ms {
                if now_ms.saturating_sub(last) < STAMP_CHECK_MS {
                    return;
                }
            }
        }
        self.last_check_ms = Some(now_ms);
        let Ok(stamp) = db.library_stamp() else { return };
        if self.stamp.as_deref() == Some(stamp.as_str()) {
            return;
        }
        match SongIndex::build(db) {
            Ok(index) => {
                log::info!("[DET-SONG] Index rebuilt: {} songs", index.song_count());
                self.index = index;
                self.stamp = Some(stamp);
            }
            Err(e) => log::error!("[DET-SONG] Could not index songs: {e}"),
        }
    }

    /// One transcript update. Finals join the rolling window; partials only look ahead.
    pub fn process(
        &mut self,
        db: &SongsDb,
        transcript: &str,
        is_final: bool,
        singing: f32,
        now_ms: u64,
    ) -> Vec<SongDetectionPayload> {
        self.refresh_index(db, now_ms, false);
        if self.index.is_empty() {
            return Vec::new();
        }
        let text = if is_final {
            self.window.push_final(transcript);
            self.window.with_partial("")
        } else {
            self.window.with_partial(transcript)
        };
        if text.split_whitespace().count() < MIN_CONTEXT_WORDS {
            return Vec::new();
        }
        let candidates = self.index.score_window(&text);
        self.tracker
            .update(&candidates, singing, transcript, now_ms)
            .iter()
            .map(SongDetectionPayload::from)
            .collect()
    }

    /// Match `text` once, leaving the rolling window and tracker untouched.
    pub fn detect_once(
        &mut self,
        db: &SongsDb,
        text: &str,
        singing: f32,
        now_ms: u64,
    ) -> Vec<SongDetectionPayload> {
        self.refresh_index(db, now_ms, true);
        if text.split_whitespace().count() < MIN_CONTEXT_WORDS {
            return Vec::new();
        }
        let candidates = self.index.score_window(text);
        SongTracker::new()
            .update(&candidates, singing, text, now_ms)
            .iter()
            .map(SongDetectionPayload::from)
            .collect()
    }

    /// Words currently held as context.
    #[cfg(test)]
    pub fn window_word_count(&self) -> usize {
        self.window.with_partial("").split_whitespace().count()
    }

    pub fn clear(&mut self) {
        self.window.clear();
        self.tracker.clear();
    }
}

impl Default for SongDetectionState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rhema_songs::{SectionType, Song, SongSection};

    fn temp_db(tag: &str) -> SongsDb {
        let path = std::env::temp_dir().join(format!("rhema-sd-{tag}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let db = SongsDb::open_writable(&path).unwrap();
        db.init_schema().unwrap();
        db
    }

    fn add_song(db: &SongsDb, title: &str, lyrics: &str) {
        let song = Song {
            id: 0, title: title.into(), author: None, composer: None, copyright: None, ccli_number: None,
            themes: vec![], source: None, source_id: None, source_hash: None,
            title_fold: String::new(), imported_at: None, updated_at: String::new(),
        };
        let sec = SongSection {
            id: 0, song_id: 0, section_type: SectionType::Verse, section_number: 1,
            lyrics: lyrics.into(), order_index: 1, lyrics_fold: String::new(),
        };
        db.create_song(&song, &[sec]).unwrap();
    }

    const RIVER: &str = "mighty river flowing gently beside quiet mountain";
    const SUNRISE: &str = "golden sunrise painting heavens over silent valleys";

    #[test]
    fn payload_serializes_snake_case_and_is_always_direct() {
        let hit = SongHit {
            song_id: 3, title: "T".into(), author: None, confidence: 0.9,
            matched_line: "l".into(), section_label: "Verse 1".into(),
            transcript_snippet: "s".into(), sounded_sung: true,
        };
        let json = serde_json::to_value(SongDetectionPayload::from(&hit)).unwrap();
        assert_eq!(json["song_id"], 3);
        assert_eq!(json["source"], "direct", "songs are never shown as Semantic");
        assert_eq!(json["sounded_sung"], true);
    }

    #[test]
    fn a_short_fragment_is_not_judged_until_there_is_enough_context() {
        let db = temp_db("context");
        add_song(&db, "Holy", "holy holy mighty redeemer\nlamb of god who reigns forever");
        let mut state = SongDetectionState::new();
        // 4 words is too little to call a song, even though they are a whole lyric line
        assert!(state.process(&db, "holy holy mighty redeemer", true, 1.0, 0).is_empty());
        // the next line arrives: together the window now holds enough to decide
        let hits = state.process(&db, "lamb of god who reigns forever", true, 1.0, 2_000);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Holy");
    }

    #[test]
    fn earlier_lines_stay_in_context_for_about_sixty_words() {
        let db = temp_db("memory");
        add_song(&db, "River Song", &format!("{RIVER}\nsecond verse words are right here today"));
        let mut state = SongDetectionState::new();
        state.process(&db, RIVER, true, 1.0, 0);
        // many unrelated words later, the first line is still within the window
        let filler = "um okay so as I was saying we should all remember this simple thing";
        for i in 0..2 {
            state.process(&db, filler, true, 1.0, 100 + i);
        }
        assert!(state.window_word_count() <= 60);
        assert!(state.window_word_count() > 30, "context should be more than 30 words");
    }

    #[test]
    fn empty_library_emits_nothing() {
        let db = temp_db("empty");
        let mut state = SongDetectionState::new();
        assert!(state.process(&db, RIVER, true, 1.0, 0).is_empty());
    }

    #[test]
    fn index_rebuilds_after_library_change_but_checks_are_throttled() {
        let db = temp_db("refresh");
        add_song(&db, "River Song", RIVER);
        let mut state = SongDetectionState::new();
        let first = state.process(&db, RIVER, true, 1.0, 0);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].title, "River Song");

        add_song(&db, "Sunrise", SUNRISE);
        // within 5 s the stamp is not re-read, so the new song is not known yet
        assert!(state.process(&db, SUNRISE, true, 1.0, 1_000).is_empty());
        // after 5 s the change is noticed without a restart
        let later = state.process(&db, SUNRISE, true, 1.0, 6_500);
        assert_eq!(later.len(), 1);
        assert_eq!(later[0].title, "Sunrise");
    }

    #[test]
    fn partials_do_not_pollute_the_window() {
        let db = temp_db("partial");
        add_song(&db, "River Song", RIVER);
        add_song(&db, "Sunrise", SUNRISE);
        let mut state = SongDetectionState::new();
        // an unrelated partial must not linger and dilute the next final
        state.process(&db, "um so as I was saying earlier today", false, 1.0, 0);
        let hits = state.process(&db, SUNRISE, true, 1.0, 100);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Sunrise");
    }

    #[test]
    fn detect_once_repeats_and_leaves_tracker_alone() {
        let db = temp_db("once");
        add_song(&db, "River Song", RIVER);
        let mut state = SongDetectionState::new();
        assert_eq!(state.detect_once(&db, RIVER, 1.0, 0).len(), 1);
        assert_eq!(state.detect_once(&db, RIVER, 1.0, 10).len(), 1, "no dedupe for manual checks");
        // and it did not mark the song as already shown for live detection
        assert_eq!(state.process(&db, RIVER, true, 1.0, 20).len(), 1);
    }

    #[test]
    fn clear_forgets_shown_songs() {
        let db = temp_db("clear");
        add_song(&db, "River Song", RIVER);
        let mut state = SongDetectionState::new();
        assert_eq!(state.process(&db, RIVER, true, 1.0, 0).len(), 1);
        assert!(state.process(&db, RIVER, true, 1.0, 100).is_empty());
        state.clear();
        assert_eq!(state.process(&db, RIVER, true, 1.0, 200).len(), 1);
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Called by the transcript worker for every partial and final transcript.
/// Emits `song_detections` only when something new or changed was found.
pub fn run_song_detection(app: &AppHandle, transcript: &str, is_final: bool) {
    let app_state: State<'_, Mutex<AppState>> = app.state();
    let detection: State<'_, Mutex<SongDetectionState>> = app.state();
    let Ok(app_state) = app_state.lock() else { return };
    let Some(db) = app_state.songs_db.as_ref() else { return };
    let singing = app_state.singing_score.get();
    let Ok(mut detection) = detection.lock() else { return };
    let payloads = detection.process(db, transcript, is_final, singing, now_ms());
    drop(detection);
    drop(app_state);
    if payloads.is_empty() {
        return;
    }
    for p in &payloads {
        log::info!("[DET-SONG] {} {:?} ({:.0}%)", p.source, p.title, p.confidence * 100.0);
    }
    let _ = app.emit(EVENT_SONG_DETECTIONS, &payloads);
}

/// Forget the rolling window and shown songs (transcription stopped or restarted).
pub fn clear_song_detection(app: &AppHandle) {
    let detection: State<'_, Mutex<SongDetectionState>> = app.state();
    let result = detection.lock();
    if let Ok(mut d) = result {
        d.clear();
    }
}

/// Match `text` once against the library without touching the live window.
/// For manual checks: `singing` overrides the live singing score (0.0–1.0).
#[tauri::command]
pub fn detect_songs(
    state: State<'_, Mutex<AppState>>,
    detection: State<'_, Mutex<SongDetectionState>>,
    text: String,
    singing: Option<f32>,
) -> Result<Vec<SongDetectionPayload>, String> {
    let app_state = state.lock().map_err(|e| e.to_string())?;
    let db = app_state
        .songs_db
        .as_ref()
        .ok_or_else(|| "Songs database not loaded".to_string())?;
    let singing = singing.unwrap_or_else(|| app_state.singing_score.get());
    let mut detection = detection.lock().map_err(|e| e.to_string())?;
    Ok(detection.detect_once(db, &text, singing, now_ms()))
}
