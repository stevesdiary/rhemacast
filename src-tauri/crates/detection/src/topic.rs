//! Subject detection for live preaching: remembers the last few things said
//! and suggests verses that fit them, not only verses being quoted.

use std::collections::{HashSet, VecDeque};
use std::time::{Duration, Instant};

use rhema_bible::search::is_filler;
use rhema_bible::BibleDb;

use crate::fusion::{fuse_rrf, FtsCandidate, VerseKey, FTS5_CONFIDENCE_DECAY, FTS5_MIN_CONFIDENCE};

/// Speech older than this no longer describes the current subject.
const WINDOW: Duration = Duration::from_secs(45);
const MAX_UTTERANCES: usize = 6;
const MAX_TERMS: usize = 24;
/// Weight of a word from earlier speech, relative to the current utterance.
const OLDER_WEIGHT: f64 = 0.5;
/// Below this share of the key words, a suggestion is noise.
const MIN_COVERAGE: f64 = 0.65;
/// Ceiling for suggestions that are not a quote, so they never read as certain.
const MAX_SUBJECT_CONFIDENCE: f64 = 0.75;

/// A suggested verse for the live detection list.
pub struct Suggestion {
    pub key: VerseKey,
    pub confidence: f64,
}

#[derive(Default)]
pub struct TopicWindow {
    utterances: VecDeque<(Instant, String)>,
}

impl TopicWindow {
    pub fn push(&mut self, text: &str, now: Instant) {
        self.utterances.push_back((now, text.to_string()));
        while self.utterances.len() > MAX_UTTERANCES
            || self.utterances.front().is_some_and(|(at, _)| now.duration_since(*at) > WINDOW)
        {
            self.utterances.pop_front();
        }
    }

    /// The remembered speech, oldest first (input for meaning-based search).
    pub fn text(&self) -> String {
        self.utterances.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>().join(" ")
    }

    /// Distinct subject words, newest first, with their weights.
    pub fn terms(&self) -> Vec<(String, f64)> {
        let mut seen = HashSet::new();
        let mut terms = Vec::new();
        for (age, (_, text)) in self.utterances.iter().rev().enumerate() {
            let weight = if age == 0 { 1.0 } else { OLDER_WEIGHT };
            for raw in text.split(|c: char| !c.is_alphabetic() && c != '\'') {
                let word = raw.trim_matches('\'').to_lowercase();
                if is_filler(&word) {
                    continue;
                }
                let stem = stem(&word);
                if seen.insert(stem.clone()) {
                    terms.push((stem, weight));
                }
            }
        }
        terms.truncate(MAX_TERMS);
        terms
    }
}

/// Trim common endings so a prefix search covers the other word forms
/// ("healed" → "heal", "worries" → "worr").
fn stem(word: &str) -> String {
    let word = word.trim_end_matches("'s");
    for suffix in ["ing", "eth", "ies", "ied", "ed", "es", "s"] {
        if let Some(base) = word.strip_suffix(suffix) {
            let shortest = if suffix == "s" { 3 } else { 4 };
            if base.len() >= shortest && !(suffix == "s" && base.ends_with('s')) {
                return base.to_string();
            }
        }
    }
    word.to_string()
}

/// Verses for the latest utterance: quotes first, then verses fitting the
/// subject of the window (by word combination, fused with `meaning_hits` from
/// the embedding index when one is loaded).
pub fn suggest(
    db: &BibleDb,
    utterance: &str,
    window: &TopicWindow,
    meaning_hits: &[(VerseKey, f64)],
    limit: usize,
) -> Vec<Suggestion> {
    let quotes = db.search_verses_for_transcript(utterance, limit).unwrap_or_default();
    let subject = db.search_verses_by_terms(&window.terms(), limit * 3).unwrap_or_default();

    let mut suggestions = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |key: VerseKey, confidence: f64| {
        if seen.insert(key) {
            suggestions.push(Suggestion { key, confidence });
        }
    };
    #[expect(clippy::cast_precision_loss, reason = "rank is small")]
    let quote_confidence =
        |base: f64, rank: usize| (base - rank as f64 * FTS5_CONFIDENCE_DECAY).max(FTS5_MIN_CONFIDENCE);
    let key = |book_number, chapter, verse| VerseKey { book_number, chapter, verse };

    let by_words: Vec<(VerseKey, f64)> = subject
        .iter()
        .filter(|h| h.coverage >= MIN_COVERAGE)
        .map(|h| (key(h.book_number, h.chapter, h.verse), h.coverage))
        .collect();
    let word_candidates: Vec<FtsCandidate> = by_words.iter().map(|&(k, _)| (k, false)).collect();

    // Quotes lead, those also on the subject first. Some places stay free so
    // a common phrase ("with your whole heart") cannot fill the whole list.
    let mut phrases: Vec<(usize, VerseKey)> = quotes
        .iter()
        .enumerate()
        .filter(|(_, h)| h.phrase_match)
        .map(|(rank, h)| (rank, key(h.book_number, h.chapter, h.verse)))
        .collect();
    phrases.sort_by_key(|(_, k)| !by_words.iter().any(|(w, _)| w == k));
    let quote_slots = if by_words.is_empty() { limit } else { limit.div_ceil(2) };
    for &(rank, k) in phrases.iter().take(quote_slots) {
        add(k, quote_confidence(0.85, rank));
    }

    for hit in fuse_rrf(meaning_hits, &word_candidates, limit) {
        let coverage = by_words.iter().find(|(k, _)| *k == hit.key).map(|&(_, c)| c);
        let strength = coverage.unwrap_or(0.0).max(hit.cosine.unwrap_or(0.0));
        add(hit.key, strength.min(1.0) * MAX_SUBJECT_CONFIDENCE);
    }

    for (rank, hit) in quotes.iter().enumerate().filter(|(_, h)| !h.phrase_match) {
        add(key(hit.book_number, hit.chapter, hit.verse), quote_confidence(0.70, rank));
    }

    suggestions.truncate(limit);
    suggestions
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terms_drop_filler_and_weigh_older_speech_less() {
        let start = Instant::now();
        let mut window = TopicWindow::default();
        window.push("God is our healer", start);
        window.push("I want to tell somebody you are healed", start);
        assert_eq!(
            window.terms(),
            vec![("heal".into(), 1.0), ("god".into(), 0.5), ("healer".into(), 0.5)]
        );
    }

    #[test]
    fn old_speech_expires() {
        let start = Instant::now();
        let mut window = TopicWindow::default();
        window.push("forgiveness", start);
        window.push("prosperity", start + WINDOW + Duration::from_secs(1));
        assert_eq!(window.text(), "prosperity");
    }
}
