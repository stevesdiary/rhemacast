use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use rhema_bible::BibleDb;
use rhema_songs::SongsDb;

pub struct AppState {
    pub bible_db: Option<BibleDb>,
    pub songs_db: Option<SongsDb>,
    pub active_translation_id: i64,
    pub audio_active: Arc<AtomicBool>,
    pub stt_active: Arc<AtomicBool>,
    pub audio_test_active: Arc<AtomicBool>,
    /// 0–1 "the voice sounds sung" score, written by the audio thread and read by song detection.
    pub singing_score: rhema_audio::SharedSingingScore,
    #[expect(dead_code, reason = "reserved for future Deepgram key injection")]
    pub deepgram_api_key: Option<String>,
    /// Set at startup when the embedding index provably mismatches the
    /// loaded ONNX model — surfaced as a UI warning banner via
    /// `detection_status`.
    pub embedding_warning: Option<String>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            bible_db: None,
            songs_db: None,
            active_translation_id: 1, // Default to first translation (KJV)
            audio_active: Arc::new(AtomicBool::new(false)),
            stt_active: Arc::new(AtomicBool::new(false)),
            audio_test_active: Arc::new(AtomicBool::new(false)),
            singing_score: rhema_audio::SharedSingingScore::default(),
            deepgram_api_key: None,
            embedding_warning: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_state_starts_with_zero_singing_score() {
        assert_eq!(AppState::new().singing_score.get(), 0.0);
    }
}
