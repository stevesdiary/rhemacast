//! Turns raw lyric-match scores into stable song suggestions.
//!
//! A song is suggested only when its match is at least 75% accurate. While the
//! voice sounds spoken the bar is higher (so a preacher quoting a lyric does
//! not trigger a card); while it sounds sung the bar is exactly 75%. Weaker
//! matches are ignored, never shown as a "maybe". A tracker keeps one card per
//! song and only reports what changed.

use crate::song_match::CandidateScore;

/// No suggestion is ever shown below this confidence.
pub const MIN_CONFIDENCE: f32 = 0.75;
/// The bar while the voice sounds fully spoken (real sermon-style sentences
/// scored up to 0.74 against worship lyrics).
const SPOKEN_CUTOFF: f32 = 0.82;
/// A shown song is re-sent when its confidence rises by this much…
const CONFIDENCE_STEP: f32 = 0.05;
/// …or after this long, and is forgotten after this long without a match.
const REFRESH_MS: u64 = 20_000;
const SNIPPET_CHARS: usize = 80;

#[derive(Clone, Debug, PartialEq)]
pub struct SongHit {
    pub song_id: i64,
    pub title: String,
    pub author: Option<String>,
    pub confidence: f32,
    pub matched_line: String,
    pub section_label: String,
    pub transcript_snippet: String,
    pub sounded_sung: bool,
}

/// Minimum confidence to show a song for a singing score (clamped to 0..=1;
/// NaN counts as 0). Falls from 0.82 (spoken) to 0.75 (sung); never lower.
pub fn accept_threshold(singing: f32) -> f32 {
    let s = if singing.is_finite() { singing.clamp(0.0, 1.0) } else { 0.0 };
    SPOKEN_CUTOFF + (MIN_CONFIDENCE - SPOKEN_CUTOFF) * s
}

struct Tracked {
    confidence: f32,
    last_emit_ms: u64,
    last_seen_ms: u64,
}

pub struct SongTracker {
    shown: std::collections::HashMap<i64, Tracked>,
}

impl SongTracker {
    pub fn new() -> Self {
        Self { shown: std::collections::HashMap::new() }
    }

    /// Hits that are new or changed since the last call.
    pub fn update(
        &mut self,
        candidates: &[CandidateScore],
        singing: f32,
        snippet: &str,
        now_ms: u64,
    ) -> Vec<SongHit> {
        self.shown.retain(|_, t| now_ms.saturating_sub(t.last_seen_ms) <= REFRESH_MS);

        let cutoff = accept_threshold(singing);
        let sounded_sung = singing.is_finite() && singing >= 0.5;
        let snippet: String = snippet.chars().take(SNIPPET_CHARS).collect();

        let mut out = Vec::new();
        for c in candidates {
            if c.score < cutoff {
                continue;
            }
            let (confidence, emit) = match self.shown.get(&c.song_id) {
                None => (c.score, true),
                Some(t) => {
                    // A card never loses confidence while the song keeps matching.
                    let confidence = c.score.max(t.confidence);
                    let emit = confidence >= t.confidence + CONFIDENCE_STEP
                        || now_ms.saturating_sub(t.last_emit_ms) >= REFRESH_MS;
                    (confidence, emit)
                }
            };

            let tracked = self.shown.entry(c.song_id).or_insert(Tracked {
                confidence,
                last_emit_ms: now_ms,
                last_seen_ms: now_ms,
            });
            tracked.last_seen_ms = now_ms;
            if emit {
                tracked.confidence = confidence;
                tracked.last_emit_ms = now_ms;
                out.push(SongHit {
                    song_id: c.song_id,
                    title: c.title.clone(),
                    author: c.author.clone(),
                    confidence,
                    matched_line: c.matched_line.clone(),
                    section_label: c.section_label.clone(),
                    transcript_snippet: snippet.clone(),
                    sounded_sung,
                });
            }
        }
        out
    }

    pub fn clear(&mut self) {
        self.shown.clear();
    }
}

impl Default for SongTracker {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(id: i64, score: f32, lines: usize) -> CandidateScore {
        CandidateScore {
            song_id: id,
            title: format!("Song {id}"),
            author: None,
            score,
            matched_line: "a line".into(),
            section_label: "Chorus 1".into(),
            lines_matched: lines,
        }
    }

    #[test]
    fn the_cutoff_is_never_below_75_percent() {
        assert_eq!(MIN_CONFIDENCE, 0.75);
        for s in [-5.0, 0.0, 0.25, 0.5, 0.75, 1.0, 9.0, f32::NAN] {
            assert!(accept_threshold(s) >= 0.75, "singing {s}: {}", accept_threshold(s));
        }
    }

    #[test]
    fn the_cutoff_eases_to_75_percent_as_singing_rises() {
        assert_eq!(accept_threshold(1.0), 0.75);
        let mut prev = accept_threshold(0.0);
        for s in [0.25, 0.5, 0.75, 1.0] {
            let t = accept_threshold(s);
            assert!(t <= prev, "{s}: {t} vs {prev}");
            prev = t;
        }
        assert_eq!(accept_threshold(-5.0), accept_threshold(0.0));
        assert_eq!(accept_threshold(9.0), accept_threshold(1.0));
        assert_eq!(accept_threshold(f32::NAN), accept_threshold(0.0));
    }

    #[test]
    fn below_75_percent_is_ignored_even_when_singing() {
        let mut t = SongTracker::new();
        assert!(t.update(&[cand(1, 0.74, 2)], 1.0, "words", 0).is_empty());
        assert!(t.update(&[cand(1, 0.5, 2)], 1.0, "words", 100).is_empty());
        assert_eq!(t.update(&[cand(1, 0.75, 2)], 1.0, "words", 200).len(), 1);
    }

    #[test]
    fn a_strong_match_shows_whether_sung_or_spoken() {
        let mut t = SongTracker::new();
        let hits = t.update(&[cand(1, 0.95, 2)], 0.0, "some words", 0);
        assert_eq!(hits.len(), 1);
        assert!(!hits[0].sounded_sung);
        let mut t = SongTracker::new();
        assert!(t.update(&[cand(1, 0.95, 2)], 1.0, "some words", 0)[0].sounded_sung);
    }

    #[test]
    fn a_decent_match_needs_the_voice_to_sound_sung() {
        // 0.78 clears the sung cutoff (0.75) but not the spoken one.
        let mut t = SongTracker::new();
        assert!(t.update(&[cand(1, 0.78, 1)], 0.0, "words", 0).is_empty());
        let mut t = SongTracker::new();
        assert_eq!(t.update(&[cand(1, 0.78, 1)], 1.0, "words", 0).len(), 1);
    }

    #[test]
    fn spoken_sermon_sentences_from_real_testing_stay_hidden() {
        // Real sermon-style sentences scored up to 0.74 against worship lyrics.
        let mut t = SongTracker::new();
        assert!(t.update(&[cand(1, 0.74, 1)], 0.0, "sermon", 0).is_empty());
    }

    #[test]
    fn repeated_chorus_gives_one_stable_card() {
        let mut t = SongTracker::new();
        let mut emitted = 0;
        for i in 0..30u64 {
            let wobble = if i % 2 == 0 { 0.02 } else { -0.02 };
            let hits = t.update(&[cand(7, 0.85 + wobble, 1)], 1.0, "chorus again", i * 600);
            assert!(hits.iter().all(|h| h.song_id == 7));
            emitted += hits.len();
        }
        assert_eq!(emitted, 1);
    }

    #[test]
    fn a_rising_match_is_sent_again() {
        let mut t = SongTracker::new();
        assert_eq!(t.update(&[cand(1, 0.78, 1)], 1.0, "w", 0).len(), 1);
        let second = t.update(&[cand(1, 0.9, 2)], 1.0, "w", 1000);
        assert_eq!(second.len(), 1);
        assert!(second[0].confidence >= 0.9);
    }

    #[test]
    fn confidence_never_drops_while_matching() {
        let mut t = SongTracker::new();
        let mut last = 0.0f32;
        for (i, score) in [0.8f32, 0.76, 0.9, 0.78, 0.97].iter().enumerate() {
            for h in t.update(&[cand(1, *score, 1)], 1.0, "w", i as u64 * 1000) {
                assert!(h.confidence >= last, "{} < {last}", h.confidence);
                last = h.confidence;
            }
        }
        assert!(last >= 0.9);
    }

    #[test]
    fn forgotten_after_silence_then_returns_as_new() {
        let mut t = SongTracker::new();
        assert_eq!(t.update(&[cand(1, 0.9, 2)], 1.0, "w", 0).len(), 1);
        assert!(t.update(&[], 1.0, "w", 25_000).is_empty());
        assert_eq!(t.update(&[cand(1, 0.9, 2)], 1.0, "w", 25_500).len(), 1);
    }

    #[test]
    fn long_snippets_are_cut_without_splitting_characters() {
        let mut t = SongTracker::new();
        let long = "ọlá ".repeat(60);
        let hits = t.update(&[cand(1, 0.95, 2)], 1.0, &long, 0);
        assert!(hits[0].transcript_snippet.chars().count() <= 81);
    }
}
