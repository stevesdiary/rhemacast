pub const EVENT_AUDIO_LEVEL: &str = "audio_level";
pub const EVENT_TRANSCRIPT_PARTIAL: &str = "transcript_partial";
pub const EVENT_TRANSCRIPT_FINAL: &str = "transcript_final";
pub const EVENT_AUDIO_SOURCE_LOST: &str = "audio_source_lost";
pub const EVENT_AUDIO_SOURCE_RECOVERED: &str = "audio_source_recovered";
pub const EVENT_AUDIO_TEST_STOPPED: &str = "audio_test_stopped";
pub const EVENT_CONCORDANCE_DETECTIONS: &str = "concordance_detections";
pub const EVENT_SINGING_LEVEL: &str = "singing_level";
pub const EVENT_SONG_DETECTIONS: &str = "song_detections";

/// How strongly the voice currently sounds sung, 0.0–1.0.
#[derive(Clone, serde::Serialize)]
pub struct SingingLevelPayload {
    pub score: f32,
}

#[derive(Clone, serde::Serialize)]
pub struct AudioLevelPayload {
    pub rms: f32,
    pub peak: f32,
}

#[derive(Clone, serde::Serialize)]
pub struct AudioTestStoppedPayload {
    /// Why the test ended: "stopped" | "timeout" | "device_lost"
    pub reason: String,
}

#[derive(Clone, serde::Serialize)]
pub struct TranscriptPayload {
    pub text: String,
    pub is_final: bool,
    pub confidence: f64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn singing_level_payload_serializes_score_field() {
        let json = serde_json::to_string(&SingingLevelPayload { score: 0.5 }).unwrap();
        assert_eq!(json, r#"{"score":0.5}"#);
        assert_eq!(EVENT_SINGING_LEVEL, "singing_level");
    }
}
