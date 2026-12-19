//! Fuzzy lyric matching for live song detection.
//!
//! A [`SongIndex`] holds every lyric line of the library (accent-folded, split
//! into words, each word weighted by rarity). [`SongIndex::score_window`]
//! scores a recent window of transcript text against it, tolerating misheard,
//! swapped and dropped words.

use crate::db::SongsDb;
use crate::error::Result;
use crate::videopsalm::fold_for_search;

/// A song that the transcript window resembles.
#[derive(Debug, Clone, PartialEq)]
pub struct CandidateScore {
    pub song_id: i64,
    pub title: String,
    pub author: Option<String>,
    /// 0.0..=1.0
    pub score: f32,
    pub matched_line: String,
    pub section_label: String,
    pub lines_matched: usize,
}

/// Lyric words under this many letters must match exactly.
const MIN_FUZZY_LEN: usize = 4;
/// A lyric line counts as matched at this weighted coverage…
const MIN_LINE_COVERAGE: f32 = 0.5;
/// …and only if this many of its rare ("significant") words were heard.
const MIN_SIGNIFICANT_WORDS: usize = 2;
/// A word is significant when its rarity weight is at least this share of the maximum.
const SIGNIFICANT_RATIO: f32 = 0.35;
/// Weight of the best line vs. each extra distinct matched line (max 2 extras).
const BEST_LINE_WEIGHT: f32 = 0.85;
const EXTRA_LINE_BONUS: f32 = 0.075;
const MAX_EXTRA_LINES: usize = 2;
const MIN_REPORTED_SCORE: f32 = 0.2;
const MAX_CANDIDATES: usize = 5;
/// Window words are tracked in a 64-bit mask, so this cannot exceed 64.
const MAX_WINDOW_WORDS: usize = 60;

struct SongEntry {
    id: i64,
    title: String,
    author: Option<String>,
}

struct LineEntry {
    song: usize,
    raw: String,
    section_label: String,
    /// Vocabulary id of each lyric word, in order.
    word_ids: Vec<u32>,
    weights: Vec<f32>,
    /// Folded text, used to count a repeated lyric line once.
    key: String,
}

struct VocabEntry {
    chars: Vec<char>,
    /// Lines containing this word.
    lines: Vec<u32>,
}

/// Every lyric line of the library, ready for fuzzy matching.
#[derive(Default)]
pub struct SongIndex {
    songs: Vec<SongEntry>,
    lines: Vec<LineEntry>,
    vocab: Vec<VocabEntry>,
    word_id: std::collections::HashMap<String, u32>,
    /// Vocabulary ids bucketed by word length, for fast fuzzy lookup.
    vocab_by_len: std::collections::HashMap<usize, Vec<u32>>,
    max_weight: f32,
}

/// Fold accents/case and split into plain words (apostrophes dropped).
fn tokenize(text: &str) -> Vec<String> {
    fold_for_search(text)
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .map(|w| w.replace('\'', ""))
        .filter(|w| !w.is_empty())
        .collect()
}

fn section_label(section_type: &str, number: i32) -> String {
    let mut chars = section_type.chars();
    let head = chars.next().map(|c| c.to_uppercase().collect::<String>()).unwrap_or_default();
    format!("{head}{} {number}", chars.as_str().replace('_', " "))
}

/// True when `a` and `b` differ by at most `max` single-letter edits.
fn within_edits(a: &[char], b: &[char], max: usize) -> bool {
    if a.len().abs_diff(b.len()) > max {
        return false;
    }
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0usize; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        cur[0] = i + 1;
        let mut row_min = cur[0];
        for (j, cb) in b.iter().enumerate() {
            let cost = usize::from(ca != cb);
            cur[j + 1] = (prev[j] + cost).min(prev[j + 1] + 1).min(cur[j] + 1);
            row_min = row_min.min(cur[j + 1]);
        }
        if row_min > max {
            return false;
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()] <= max
}

/// Fuzzy word equality on pre-split characters: exact, or within 1 edit for
/// 4–6 letter words and 2 edits for 7+ (shorter words must match exactly).
fn chars_match(a: &[char], b: &[char]) -> bool {
    if a == b {
        return true;
    }
    if a.len() < MIN_FUZZY_LEN || b.len() < MIN_FUZZY_LEN {
        return false;
    }
    let max = if a.len().max(b.len()) >= 7 { 2 } else { 1 };
    within_edits(a, b, max)
}

impl SongIndex {
    pub fn empty() -> Self {
        Self::default()
    }

    pub fn build(db: &SongsDb) -> Result<Self> {
        let rows: Vec<(i64, String, Option<String>, String, i32, String)> = {
            let conn = db.conn.lock().unwrap();
            let mut stmt = conn.prepare(
                "SELECT s.id, s.title, s.author, ss.section_type, ss.section_number, ss.lyrics
                 FROM songs s JOIN song_sections ss ON ss.song_id = s.id
                 ORDER BY s.id, ss.order_index, ss.id",
            )?;
            let mapped = stmt.query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
            })?;
            mapped.collect::<std::result::Result<Vec<_>, _>>()?
        };

        let mut index = SongIndex::default();
        let mut raw_lines: Vec<(usize, String, String, Vec<String>)> = Vec::new();
        let mut song_slot: std::collections::HashMap<i64, usize> = std::collections::HashMap::new();
        for (id, title, author, stype, num, lyrics) in rows {
            let slot = *song_slot.entry(id).or_insert_with(|| {
                index.songs.push(SongEntry { id, title: title.clone(), author: author.clone() });
                index.songs.len() - 1
            });
            let label = section_label(&stype, num);
            for line in lyrics.lines() {
                let words = tokenize(line);
                if words.len() >= 2 {
                    raw_lines.push((slot, line.trim().to_string(), label.clone(), words));
                }
            }
        }

        // Vocabulary: one id per distinct word, with the lines that contain it.
        for (li, (_, _, _, words)) in raw_lines.iter().enumerate() {
            for w in words {
                let id = *index.word_id.entry(w.clone()).or_insert_with(|| {
                    index.vocab.push(VocabEntry { chars: w.chars().collect(), lines: Vec::new() });
                    (index.vocab.len() - 1) as u32
                });
                let lines = &mut index.vocab[id as usize].lines;
                if lines.last() != Some(&(li as u32)) {
                    lines.push(li as u32);
                }
            }
        }
        for (id, entry) in index.vocab.iter().enumerate() {
            index.vocab_by_len.entry(entry.chars.len()).or_default().push(id as u32);
        }

        // Rarity weight per word: rare words count for more.
        let n = raw_lines.len() as f32;
        let weight_of: Vec<f32> = index
            .vocab
            .iter()
            .map(|v| ((n + 1.0) / (v.lines.len() as f32 + 0.5)).ln().max(0.01))
            .collect();
        index.max_weight = ((n + 1.0) / 1.5).ln().max(0.01);

        for (song, raw, section_label, words) in raw_lines {
            let word_ids: Vec<u32> = words.iter().map(|w| index.word_id[w]).collect();
            let weights = word_ids.iter().map(|id| weight_of[*id as usize]).collect();
            index.lines.push(LineEntry { song, key: words.join(" "), raw, section_label, word_ids, weights });
        }
        Ok(index)
    }

    pub fn is_empty(&self) -> bool {
        self.lines.is_empty()
    }

    pub fn song_count(&self) -> usize {
        self.songs.len()
    }

    /// At most 5 candidates with `score >= 0.2`, best first.
    pub fn score_window(&self, text: &str) -> Vec<CandidateScore> {
        if self.is_empty() {
            return Vec::new();
        }
        let mut window = tokenize(text);
        if window.len() > MAX_WINDOW_WORDS {
            window.drain(..window.len() - MAX_WINDOW_WORDS);
        }
        if window.len() < 2 {
            return Vec::new();
        }

        // For each vocabulary word, a bitmask of the window positions it matches
        // (exactly or fuzzily). This is the only place edit distance is computed.
        let mut positions: std::collections::HashMap<&str, u64> = std::collections::HashMap::new();
        for (pos, token) in window.iter().enumerate() {
            *positions.entry(token.as_str()).or_insert(0) |= 1u64 << pos;
        }
        let mut masks: std::collections::HashMap<u32, u64> = std::collections::HashMap::new();
        for (token, bits) in &positions {
            if let Some(&id) = self.word_id.get(*token) {
                *masks.entry(id).or_insert(0) |= bits;
            }
            let chars: Vec<char> = token.chars().collect();
            if chars.len() >= MIN_FUZZY_LEN {
                for len in chars.len().saturating_sub(2)..=chars.len() + 2 {
                    for &id in self.vocab_by_len.get(&len).into_iter().flatten() {
                        if chars_match(&self.vocab[id as usize].chars, &chars) {
                            *masks.entry(id).or_insert(0) |= bits;
                        }
                    }
                }
            }
        }

        let mut candidates: std::collections::HashSet<u32> = std::collections::HashSet::new();
        for id in masks.keys() {
            candidates.extend(self.vocab[*id as usize].lines.iter().copied());
        }

        // Per song: best coverage and the distinct matched lines.
        struct SongHitAcc {
            best: f32,
            best_line: u32,
            distinct: std::collections::HashSet<String>,
        }
        let mut per_song: std::collections::HashMap<usize, SongHitAcc> = std::collections::HashMap::new();
        for li in candidates {
            let line = &self.lines[li as usize];
            let Some(coverage) = self.line_coverage(line, &masks, window.len()) else { continue };
            let acc = per_song.entry(line.song).or_insert(SongHitAcc {
                best: 0.0,
                best_line: li,
                distinct: Default::default(),
            });
            acc.distinct.insert(line.key.clone());
            if coverage > acc.best {
                acc.best = coverage;
                acc.best_line = li;
            }
        }

        let mut out: Vec<CandidateScore> = per_song
            .into_iter()
            .map(|(song, acc)| {
                let extra = (acc.distinct.len() - 1).min(MAX_EXTRA_LINES) as f32;
                let score = (acc.best * BEST_LINE_WEIGHT + extra * EXTRA_LINE_BONUS).min(1.0);
                let line = &self.lines[acc.best_line as usize];
                let entry = &self.songs[song];
                CandidateScore {
                    song_id: entry.id,
                    title: entry.title.clone(),
                    author: entry.author.clone(),
                    score,
                    matched_line: line.raw.clone(),
                    section_label: line.section_label.clone(),
                    lines_matched: acc.distinct.len(),
                }
            })
            .filter(|c| c.score >= MIN_REPORTED_SCORE)
            .collect();
        out.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(a.song_id.cmp(&b.song_id))
        });
        out.truncate(MAX_CANDIDATES);
        out
    }

    /// Weighted, in-order coverage of `line` by the window (misheard words allowed),
    /// or `None` when the line does not count as matched.
    fn line_coverage(
        &self,
        line: &LineEntry,
        masks: &std::collections::HashMap<u32, u64>,
        window_len: usize,
    ) -> Option<f32> {
        let (l, w) = (line.word_ids.len(), window_len);
        let hit = |i: usize, j: usize| -> bool {
            masks.get(&line.word_ids[i]).is_some_and(|m| (m >> j) & 1 == 1)
        };
        // dp[i][j]: best matched weight using the first i lyric words and j window words
        let mut dp = vec![vec![0.0f32; w + 1]; l + 1];
        for i in 1..=l {
            for j in 1..=w {
                let mut best = dp[i - 1][j].max(dp[i][j - 1]);
                if hit(i - 1, j - 1) {
                    best = best.max(dp[i - 1][j - 1] + line.weights[i - 1]);
                }
                dp[i][j] = best;
            }
        }
        let total: f32 = line.weights.iter().sum();
        if total <= 0.0 {
            return None;
        }
        let coverage = dp[l][w] / total;

        // Walk back to count how many significant words were actually heard.
        let (mut i, mut j, mut significant) = (l, w, 0usize);
        while i > 0 && j > 0 {
            if dp[i][j] == dp[i - 1][j] {
                i -= 1;
            } else if dp[i][j] == dp[i][j - 1] {
                j -= 1;
            } else {
                if line.weights[i - 1] >= SIGNIFICANT_RATIO * self.max_weight {
                    significant += 1;
                }
                i -= 1;
                j -= 1;
            }
        }
        (coverage >= MIN_LINE_COVERAGE && significant >= MIN_SIGNIFICANT_WORDS).then_some(coverage)
    }
}

/// The last few words of finalised transcript plus the current partial.
pub struct TranscriptWindow {
    max_words: usize,
    words: std::collections::VecDeque<String>,
}

impl TranscriptWindow {
    pub fn new(max_words: usize) -> Self {
        Self { max_words, words: std::collections::VecDeque::new() }
    }

    pub fn push_final(&mut self, text: &str) {
        self.words.extend(text.split_whitespace().map(str::to_string));
        while self.words.len() > self.max_words {
            self.words.pop_front();
        }
    }

    /// Finals plus the in-progress partial, limited to the last `max_words` words.
    pub fn with_partial(&self, partial: &str) -> String {
        let mut all: Vec<&str> = self.words.iter().map(String::as_str).collect();
        all.extend(partial.split_whitespace());
        let start = all.len().saturating_sub(self.max_words);
        all[start..].join(" ")
    }

    pub fn clear(&mut self) {
        self.words.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{SectionType, Song, SongSection};

    /// A temp-file library: each entry is (title, lyrics of one section per item).
    fn library(songs: &[(&str, &[&str])]) -> SongsDb {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static N: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "rhema-match-{}-{}.db",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_file(&path);
        let db = SongsDb::open_writable(&path).unwrap();
        db.init_schema().unwrap();
        for (title, sections) in songs {
            let song = Song {
                id: 0,
                title: title.to_string(),
                author: Some("Anon".into()),
                composer: None,
                copyright: None,
                ccli_number: None,
                themes: vec![],
                source: None,
                source_id: None,
                source_hash: None,
                title_fold: String::new(),
                imported_at: None,
                updated_at: String::new(),
            };
            let secs: Vec<SongSection> = sections
                .iter()
                .enumerate()
                .map(|(i, l)| SongSection {
                    id: 0,
                    song_id: 0,
                    section_type: if i == 0 { SectionType::Verse } else { SectionType::Chorus },
                    section_number: 1,
                    lyrics: l.to_string(),
                    order_index: i as i32 + 1,
                    lyrics_fold: String::new(),
                })
                .collect();
            db.create_song(&song, &secs).unwrap();
        }
        db
    }

    fn top(index: &SongIndex, text: &str) -> Option<CandidateScore> {
        index.score_window(text).into_iter().next()
    }

    #[test]
    fn exact_line_matches_its_song_with_high_score() {
        let db = library(&[
            ("River Song", &["mighty river flowing gently beside quiet mountain"]),
            ("Other", &["golden sunrise painting heavens over silent valleys"]),
        ]);
        let index = SongIndex::build(&db).unwrap();
        let hit = top(&index, "mighty river flowing gently beside quiet mountain").unwrap();
        assert_eq!(hit.title, "River Song");
        assert!(hit.score > 0.8, "score {}", hit.score);
        assert_eq!(hit.matched_line, "mighty river flowing gently beside quiet mountain");
    }

    #[test]
    fn matching_ignores_case_punctuation_and_accents() {
        let db = library(&[("Ọlọrun", &["Ọlọrun ńlá"]), ("Filler", &["alpha beta gamma delta"])]);
        let index = SongIndex::build(&db).unwrap();
        let hit = top(&index, "OLORUN, nla!").unwrap();
        assert_eq!(hit.title, "Ọlọrun");
        assert!(hit.score > 0.8, "score {}", hit.score);
    }

    #[test]
    fn tolerates_misheard_and_dropped_words() {
        let db = library(&[
            ("River Song", &["mighty river flowing gently beside quiet mountain"]),
            ("Other", &["golden sunrise painting heavens over silent valleys"]),
        ]);
        let index = SongIndex::build(&db).unwrap();
        // "gently" heard as "gentle", "quiet" dropped
        let hit = top(&index, "mighty river flowing gentle beside mountain").unwrap();
        assert_eq!(hit.title, "River Song");
        assert!(hit.score > 0.5, "score {}", hit.score);
    }

    #[test]
    fn unrelated_text_matches_nothing() {
        let db = library(&[("River Song", &["mighty river flowing gently beside quiet mountain"])]);
        let index = SongIndex::build(&db).unwrap();
        assert!(index
            .score_window("today we open our bibles and consider the budget for next quarter")
            .is_empty());
    }

    #[test]
    fn common_phrase_alone_matches_nothing() {
        // Many songs share "praise the lord" / "hallelujah"; each line also has its own rare word.
        let lines: Vec<String> = (0..14)
            .map(|i| format!("praise the lord hallelujah uniqueword{i}"))
            .collect();
        let songs: Vec<(String, Vec<&str>)> = lines
            .iter()
            .enumerate()
            .map(|(i, l)| (format!("Song {i}"), vec![l.as_str()]))
            .collect();
        let refs: Vec<(&str, &[&str])> = songs.iter().map(|(t, l)| (t.as_str(), l.as_slice())).collect();
        let index = SongIndex::build(&library(&refs)).unwrap();
        assert!(index.score_window("praise the Lord").is_empty());
        assert!(index.score_window("hallelujah").is_empty());
    }

    #[test]
    fn two_lines_beat_one_line() {
        let db = library(&[
            ("A", &["alpha beta gamma delta\nepsilon zeta theta kappa"]),
            ("B", &["lambda sigma omega upsilon"]),
        ]);
        let index = SongIndex::build(&db).unwrap();
        let one = top(&index, "alpha beta gamma delta").unwrap();
        let two = top(&index, "alpha beta gamma delta epsilon zeta theta kappa").unwrap();
        assert_eq!(two.title, "A");
        assert!(two.score > one.score, "{} vs {}", two.score, one.score);
        assert_eq!(two.lines_matched, 2);
        assert_eq!(one.lines_matched, 1);
    }

    #[test]
    fn shared_chorus_returns_both_songs() {
        let chorus = "holy holy holy mighty redeemer";
        let db = library(&[("One", &["first verse words here", chorus]), ("Two", &["second verse other words", chorus])]);
        let index = SongIndex::build(&db).unwrap();
        let titles: Vec<String> = index.score_window(chorus).into_iter().map(|c| c.title).collect();
        assert!(titles.contains(&"One".to_string()) && titles.contains(&"Two".to_string()), "{titles:?}");
    }

    #[test]
    fn empty_library_returns_nothing() {
        let index = SongIndex::empty();
        assert!(index.is_empty());
        assert_eq!(index.song_count(), 0);
        assert!(index.score_window("anything at all").is_empty());
        let built = SongIndex::build(&library(&[])).unwrap();
        assert!(built.is_empty());
    }

    #[test]
    fn seven_hundred_songs_score_in_time() {
        // deterministic pseudo-random lines over a 3000-word vocabulary
        let mut seed = 7u64;
        let mut next = move || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) as usize
        };
        let songs: Vec<(String, String)> = (0..700)
            .map(|i| {
                let lines: Vec<String> = (0..6)
                    .map(|_| (0..6).map(|_| format!("w{}", next() % 3000)).collect::<Vec<_>>().join(" "))
                    .collect();
                (format!("Song {i}"), lines.join("\n"))
            })
            .collect();
        let refs: Vec<(&str, Vec<&str>)> = songs.iter().map(|(t, l)| (t.as_str(), vec![l.as_str()])).collect();
        let refs2: Vec<(&str, &[&str])> = refs.iter().map(|(t, l)| (*t, l.as_slice())).collect();
        let index = SongIndex::build(&library(&refs2)).unwrap();
        let window = (0..25).map(|_| format!("w{}", next() % 3000)).collect::<Vec<_>>().join(" ");
        let started = std::time::Instant::now();
        let _ = index.score_window(&window);
        assert!(started.elapsed().as_millis() < 250, "took {:?}", started.elapsed());
    }

    #[test]
    fn window_keeps_only_recent_words() {
        let mut w = TranscriptWindow::new(5);
        w.push_final("a b c d");
        w.push_final("e f g");
        assert_eq!(w.with_partial("h"), "d e f g h");
        w.clear();
        assert_eq!(w.with_partial(""), "");
    }

    /// Real-songbook check; runs only when VIDEOPSALM_SAMPLE points at a songbook.
    /// Prints counts only, never lyrics.
    #[test]
    fn real_songbook_songs_are_found_from_their_own_lines() {
        let Ok(path) = std::env::var("VIDEOPSALM_SAMPLE") else { return; };
        let db = library(&[]);
        let source = crate::videopsalm::load_videopsalm_source(std::path::Path::new(&path)).unwrap();
        db.apply_videopsalm_import(&source, &crate::models::ImportDecisions { confirm_apply: false }, &mut |_, _| {}).unwrap();
        let index = SongIndex::build(&db).unwrap();

        let (mut tested, mut first, mut top3, mut missing) = (0, 0, 0, 0);
        for song in &source.songs {
            // two consecutive non-trivial lyric lines, with one middle word dropped
            let lines: Vec<&str> = song
                .sections
                .iter()
                .flat_map(|s| s.lyrics.lines())
                .map(str::trim)
                .filter(|l| l.split_whitespace().count() >= 3)
                .collect();
            if lines.len() < 2 {
                continue;
            }
            let joined = format!("{} {}", lines[0], lines[1]);
            let mut words: Vec<&str> = joined.split_whitespace().collect();
            words.remove(words.len() / 2);
            let hits = index.score_window(&words.join(" "));
            let id = db
                .list_songs()
                .unwrap()
                .into_iter()
                .find(|s| s.source_id.as_deref() == song.guid.as_deref())
                .map(|s| s.id);
            tested += 1;
            match hits.iter().position(|h| Some(h.song_id) == id) {
                Some(0) => { first += 1; top3 += 1 }
                Some(p) if p < 3 => top3 += 1,
                Some(_) => {}
                None => missing += 1,
            }
        }
        eprintln!("REAL-SONGBOOK tested={tested} first={first} top3={top3} missing={missing}");

        // Ordinary preaching must not look like a song while the voice sounds spoken.
        let sermon = [
            "brothers and sisters today we are going to talk about faith and how God loves each one of us",
            "turn with me in your bible and let us look at what the Lord is saying to his people in this season",
            "I want you to know that the Lord is good all the time and he is worthy of all our praise and thanks",
            "if you are here today and you do not know Jesus he is calling you to come and receive his grace",
            "let us pray father we thank you for this day we thank you for your mercy and your love",
        ];
        let mut worst = 0.0f32;
        for text in sermon {
            for hit in index.score_window(text) {
                worst = worst.max(hit.score);
            }
        }
        eprintln!("REAL-SONGBOOK sermon-worst-score={worst:.2} (spoken cutoff {:.2})", crate::song_track::accept_threshold(0.0));
        assert!(worst + 0.05 < crate::song_track::accept_threshold(0.0), "a sermon sentence reached {worst:.2}, too close to the spoken cutoff");
        assert!(tested >= 40, "too few songs usable for the check: {tested}");
        assert!(top3 * 10 >= tested * 9, "only {top3}/{tested} songs were in the top 3");
    }
}
