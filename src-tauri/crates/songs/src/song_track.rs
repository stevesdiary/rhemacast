//! Turns raw lyric-match scores into stable Direct / Semantic song suggestions.
//!
//! How sung the voice sounds shifts the cut-offs: while singing, a looser match
//! is accepted; while speaking, only a near-exact one is. A tracker keeps one
//! card per song and only reports what changed.

use crate::song_match::CandidateScore;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SongTier {
    Direct,
    Semantic,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SongHit {
    pub song_id: i64,
    pub title: String,
    pub author: Option<String>,
    pub confidence: f32,
    pub tier: SongTier,
    pub matched_line: String,
    pub section_label: String,
    pub transcript_snippet: String,
    pub sounded_sung: bool,
}

/// Cut-offs when the voice sounds fully spoken and fully sung.
const SPOKEN: (f32, f32) = (0.82, 0.92);
const SUNG: (f32, f32) = (0.45, 0.75);
/// A shown song is re-sent when its confidence rises by this much…
const CONFIDENCE_STEP: f32 = 0.05;
/// …or after this long, and is forgotten after this long without a match.
const REFRESH_MS: u64 = 20_000;
const SNIPPET_CHARS: usize = 80;

/// `(semantic_cutoff, direct_cutoff)` for a singing score (clamped to 0..=1; NaN counts as 0).
pub fn thresholds(singing: f32) -> (f32, f32) {
    let s = if singing.is_finite() { singing.clamp(0.0, 1.0) } else { 0.0 };
    (
        SPOKEN.0 + (SUNG.0 - SPOKEN.0) * s,
        SPOKEN.1 + (SUNG.1 - SPOKEN.1) * s,
    )
}

struct Tracked {
    tier: SongTier,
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

        let (semantic_cut, direct_cut) = thresholds(singing);
        let sounded_sung = singing.is_finite() && singing >= 0.5;
        let snippet: String = snippet.chars().take(SNIPPET_CHARS).collect();

        let mut out = Vec::new();
        for c in candidates {
            let tier = if c.score >= direct_cut {
                SongTier::Direct
            } else if c.score >= semantic_cut {
                SongTier::Semantic
            } else {
                continue;
            };

            let (confidence, tier, emit) = match self.shown.get_mut(&c.song_id) {
                None => (c.score, tier, true),
                Some(t) => {
                    // A card never loses confidence or rank while the song keeps matching.
                    let confidence = c.score.max(t.confidence);
                    let tier = if t.tier == SongTier::Direct { SongTier::Direct } else { tier };
                    let emit = tier != t.tier
                        || confidence >= t.confidence + CONFIDENCE_STEP
                        || now_ms.saturating_sub(t.last_emit_ms) >= REFRESH_MS;
                    (confidence, tier, emit)
                }
            };

            let tracked = self.shown.entry(c.song_id).or_insert(Tracked {
                tier,
                confidence,
                last_emit_ms: now_ms,
                last_seen_ms: now_ms,
            });
            tracked.last_seen_ms = now_ms;
            if emit {
                tracked.tier = tier;
                tracked.confidence = confidence;
                tracked.last_emit_ms = now_ms;
                out.push(SongHit {
                    song_id: c.song_id,
                    title: c.title.clone(),
                    author: c.author.clone(),
                    confidence,
                    tier,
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
    fn thresholds_fall_as_singing_rises() {
        let mut prev = thresholds(0.0);
        for s in [0.25, 0.5, 0.75, 1.0] {
            let t = thresholds(s);
            assert!(t.0 <= prev.0 && t.1 <= prev.1, "{s}: {t:?} vs {prev:?}");
            assert!(t.0 < t.1);
            prev = t;
        }
        assert_eq!(thresholds(-5.0), thresholds(0.0));
        assert_eq!(thresholds(9.0), thresholds(1.0));
        assert_eq!(thresholds(f32::NAN), thresholds(0.0));
    }

    #[test]
    fn spoken_voice_needs_a_near_complete_line_for_semantic() {
        // Real sermon sentences scored up to 0.74 against worship lyrics.
        assert!(thresholds(0.0).0 >= 0.8);
        let mut t = SongTracker::new();
        assert!(t.update(&[cand(1, 0.74, 1)], 0.0, "sermon", 0).is_empty());
    }

    #[test]
    fn strong_match_is_direct_even_when_spoken() {
        let mut t = SongTracker::new();
        let hits = t.update(&[cand(1, 0.95, 2)], 0.0, "some words", 0);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].tier, SongTier::Direct);
        assert!(!hits[0].sounded_sung);
    }

    #[test]
    fn loose_match_is_semantic_only_when_singing() {
        let mut t = SongTracker::new();
        let sung = t.update(&[cand(1, 0.6, 1)], 1.0, "words", 0);
        assert_eq!(sung.len(), 1);
        assert_eq!(sung[0].tier, SongTier::Semantic);
        assert!(sung[0].sounded_sung);
        let mut t = SongTracker::new();
        assert!(t.update(&[cand(1, 0.6, 1)], 0.0, "words", 0).is_empty());
    }

    #[test]
    fn spoken_quote_of_one_line_is_not_a_song() {
        let mut t = SongTracker::new();
        assert!(t.update(&[cand(1, 0.7, 1)], 0.0, "the preacher quotes a line", 0).is_empty());
    }

    #[test]
    fn repeated_chorus_gives_one_stable_card() {
        let mut t = SongTracker::new();
        let mut emitted = 0;
        for i in 0..30u64 {
            let wobble = if i % 2 == 0 { 0.02 } else { -0.02 };
            let hits = t.update(&[cand(7, 0.8 + wobble, 1)], 1.0, "chorus again", i * 600);
            assert!(hits.iter().all(|h| h.song_id == 7));
            emitted += hits.len();
        }
        assert_eq!(emitted, 1);
    }

    #[test]
    fn upgrade_from_semantic_to_direct_is_emitted() {
        let mut t = SongTracker::new();
        let first = t.update(&[cand(1, 0.6, 1)], 1.0, "w", 0);
        assert_eq!(first[0].tier, SongTier::Semantic);
        let second = t.update(&[cand(1, 0.85, 2)], 1.0, "w", 1000);
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].tier, SongTier::Direct);
    }

    #[test]
    fn confidence_never_drops_while_matching() {
        let mut t = SongTracker::new();
        let mut last = 0.0f32;
        for (i, score) in [0.8f32, 0.7, 0.9, 0.75, 0.97].iter().enumerate() {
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
