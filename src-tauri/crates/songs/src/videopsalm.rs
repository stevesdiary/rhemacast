use std::fs::File;
use std::io::{Read};
use std::path::Path;

use serde::Deserialize;

use crate::error::{Result, SongsError};
use crate::models::SectionType;

#[derive(Debug, Clone, Deserialize)]
pub struct RawSong {
    #[serde(default, alias = "Guid", alias = "guid")]
    pub guid: Option<String>,
    #[serde(default, alias = "Text", alias = "text", alias = "Title", alias = "title")]
    pub title: Option<String>,
    #[serde(default, alias = "Verses", alias = "verses")]
    pub verses: Vec<RawVerse>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RawVerse {
    #[serde(default, alias = "Text", alias = "text")]
    pub text: String,
    #[serde(default, alias = "ID", alias = "Id", alias = "id")]
    pub id: Option<i64>,
    #[serde(default, alias = "Tag", alias = "tag")]
    pub tag: Option<RawTag>,
}

/// VideoPsalm writes `Tag` as a number in real exports (and may write a word).
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum RawTag {
    Number(i64),
    Word(String),
}

impl RawTag {
    pub fn as_label(&self) -> String {
        match self {
            RawTag::Number(n) => n.to_string(),
            RawTag::Word(w) => w.trim().to_string(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ParsedSong {
    pub guid: Option<String>,
    pub title: String,
    pub verses: Vec<ParsedVerse>,
    pub source_name: String,
}

#[derive(Debug, Clone)]
pub struct ParsedVerse {
    pub id: Option<i64>,
    pub tag: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct MappedSection {
    pub section_type: SectionType,
    pub section_number: i32,
    pub lyrics: String,
    pub source_index: usize,
}

#[derive(Debug, Clone)]
pub struct MappedSong {
    pub guid: Option<String>,
    pub title: String,
    pub title_fold: String,
    pub sections: Vec<MappedSection>,
    pub arrangement_source_indexes: Vec<usize>,
    /// Play order as indexes into `sections`.
    pub arrangement: Vec<usize>,
    pub source_hash: String,
}

#[derive(Debug, Clone)]
pub struct SongImportIssue {
    pub source_name: String,
    pub identifier: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone)]
pub struct LoadedSource {
    pub songs: Vec<MappedSong>,
    pub issues: Vec<SongImportIssue>,
}

pub fn parse_song_json_tolerant(input: &str) -> Result<RawSong> {
    match serde_json::from_str::<RawSong>(input) {
        Ok(song) => Ok(song),
        Err(_) => {
            let repaired = repair_videopsalm_json(input);
            serde_json::from_str::<RawSong>(&repaired).map_err(|e| {
                SongsError::InvalidInput(format!("Invalid VideoPsalm song JSON: {e}"))
            })
        }
    }
}

fn repair_videopsalm_json(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 32);
    let mut chars = input.chars().peekable();
    let mut in_string = false;
    let mut escape = false;
    let mut string_start = 0usize;
    let mut buf = String::with_capacity(input.len() + 32);

    while let Some(ch) = chars.next() {
        buf.push(ch);
        if in_string {
            if escape {
                escape = false;
                continue;
            }
            match ch {
                '\\' => escape = true,
                '"' => {
                    in_string = false;
                    // copy buffered string as-is
                    out.push_str(&buf[string_start..]);
                    buf.truncate(string_start);
                }
                '\n' => {
                    // replace raw newline inside string with escaped newline
                    buf.pop();
                    buf.push_str("\\n");
                }
                '\r' => {
                    buf.pop();
                    if matches!(chars.peek(), Some('\n')) {
                        // handled when \n consumed
                    }
                }
                '\t' => {
                    buf.pop();
                    buf.push_str("\\t");
                }
                _ => {}
            }
        } else {
            match ch {
                '"' => {
                    // flush pending non-string chars then start string
                    let prefix_len = buf.len() - ch.len_utf8();
                    let (prefix, _) = buf.split_at(prefix_len);
                    let prefix = prefix[string_start..].to_string();
                    out.push_str(&quote_unquoted_keys(&prefix));
                    buf.clear();
                    buf.push('"');
                    string_start = 0;
                    in_string = true;
                }
                _ => {}
            }
        }
    }

    if in_string {
        // unterminated; best effort
        out.push_str(&buf[string_start..]);
    } else {
        let tail = buf[string_start..].to_string();
        out.push_str(&quote_unquoted_keys(&tail));
    }
    strip_trailing_commas(&out)
}

fn strip_trailing_commas(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut in_string = false;
    let mut escape = false;
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if in_string {
            out.push(ch);
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == ',' {
            let mut j = i + 1;
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if matches!(chars.get(j), Some('}') | Some(']')) {
                i += 1;
                continue;
            }
        }
        out.push(ch);
        i += 1;
    }
    out
}

fn quote_unquoted_keys(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len() + 16);
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = i;
            let mut j = i + 1;
            while j < chars.len() && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
                j += 1;
            }
            let mut k = j;
            while k < chars.len() && chars[k].is_whitespace() {
                k += 1;
            }
            let is_key = k < chars.len() && chars[k] == ':' && (k + 1 >= chars.len() || chars[k + 1] != ':');
            let prev_non_ws = out.chars().rev().find(|c| !c.is_whitespace());
            let in_key_position = matches!(prev_non_ws, Some('{') | Some(','));
            if is_key && in_key_position {
                out.push('"');
                for c in &chars[start..j] {
                    out.push(*c);
                }
                out.push('"');
                i = j;
                continue;
            }
            for c in &chars[start..j] {
                out.push(*c);
            }
            i = j;
            continue;
        }
        out.push(ch);
        i += 1;
    }
    out
}

pub fn normalize_text(input: &str) -> String {
    let mut s = input.replace("\r\n", "\n").replace('\r', "\n");
    s = strip_angle_tags(&s);
    s = nfc(&s);
    let mut lines: Vec<String> = s
        .lines()
        .map(|l| l.trim_end().to_string())
        .collect();
    // trim empty lines at ends
    while lines.first().is_some_and(|l| l.trim().is_empty()) { lines.remove(0); }
    while lines.last().is_some_and(|l| l.trim().is_empty()) { lines.pop(); }
    // collapse 3+ blank lines to 1 blank line
    let mut collapsed: Vec<String> = Vec::new();
    let mut blank_run = 0usize;
    for line in lines {
        if line.trim().is_empty() {
            blank_run += 1;
            if blank_run <= 1 { collapsed.push(String::new()); }
        } else {
            blank_run = 0;
            collapsed.push(line);
        }
    }
    collapsed.join("\n").trim().to_string()
}

pub fn normalize_title(input: &str) -> String {
    normalize_text(input).lines().next().unwrap_or("").trim().to_string()
}

fn strip_angle_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '<' {
            // consume until '>' if looks like tag
            let mut tag = String::new();
            let mut closed = false;
            while let Some(&n) = chars.peek() {
                chars.next();
                if n == '>' { closed = true; break; }
                tag.push(n);
                if tag.len() > 40 { // not a tag, bail out
                    out.push('<');
                    out.push_str(&tag);
                    closed = true;
                    break;
                }
            }
            if !closed {
                out.push('<');
                out.push_str(&tag);
            }
            // drop tag
        } else {
            out.push(ch);
        }
    }
    out
}

fn nfc(input: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    input.nfc().collect()
}

pub fn fold_for_search(input: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    let normalized = normalize_text(input);
    let mut out = String::with_capacity(normalized.len());
    for d in normalized.nfd() {
        if is_combining_mark(d) { continue; }
        for m in map_fold_char(d).chars() {
            out.extend(m.to_lowercase());
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_combining_mark(ch: char) -> bool {
    ('\u{0300}'..='\u{036F}').contains(&ch)
        || ('\u{1AB0}'..='\u{1AFF}').contains(&ch)
        || ('\u{1DC0}'..='\u{1DFF}').contains(&ch)
        || ('\u{20D0}'..='\u{20FF}').contains(&ch)
        || ('\u{FE20}'..='\u{FE2F}').contains(&ch)
}

fn map_fold_char(ch: char) -> String {
    match ch {
        'ɓ' | 'Ɓ' => "b".into(),
        'ɗ' | 'Ɗ' => "d".into(),
        'ƙ' | 'Ƙ' => "k".into(),
        'ŋ' | 'Ŋ' => "n".into(),
        'ø' | 'Ø' => "o".into(),
        'æ' | 'Æ' => "ae".into(),
        'œ' | 'Œ' => "oe".into(),
        'ß' => "ss".into(),
        'ł' | 'Ł' => "l".into(),
        'đ' | 'Đ' => "d".into(),
        '’' | '‘' | 'ʼ' => "'".into(),
        _ => ch.to_string(),
    }
}


pub fn map_song(song: &ParsedSong) -> Result<MappedSong> {
    let mut sections: Vec<MappedSection> = Vec::new();
    let mut arrangement_source_indexes: Vec<usize> = Vec::new();
    let mut counters: std::collections::HashMap<String, i32> = std::collections::HashMap::new();
    // A verse repeats an earlier one only when it carries the same ID *and* the same
    // text. IDs alone are not enough: real exports reuse ID 0 for different verses.
    let mut seen: Vec<(i64, String, usize)> = Vec::new();

    for (idx, verse) in song.verses.iter().enumerate() {
        let lyrics = normalize_text(&verse.text);
        if lyrics.is_empty() {
            continue;
        }

        if let Some(id) = verse.id {
            if let Some((_, _, first)) = seen.iter().find(|(i, t, _)| *i == id && *t == lyrics) {
                arrangement_source_indexes.push(*first);
                continue;
            }
            seen.push((id, lyrics.clone(), idx));
        }

        let section_type = section_type_for_tag(verse.tag.as_deref());
        let counter = counters.entry(section_type.as_str().to_string()).or_insert(0);
        *counter += 1;

        sections.push(MappedSection {
            section_type,
            section_number: *counter,
            lyrics,
            source_index: idx,
        });
        arrangement_source_indexes.push(idx);
    }

    if sections.is_empty() {
        return Err(SongsError::InvalidInput("Song has no lyrics".to_string()));
    }

    let title = normalize_title(&song.title);
    let title = if title.is_empty() { "Untitled Song".to_string() } else { title };
    let title_fold = fold_for_search(&title);
    let arrangement: Vec<usize> = arrangement_source_indexes
        .iter()
        .filter_map(|src| sections.iter().position(|s| s.source_index == *src))
        .collect();
    let section_parts: Vec<(String, i32, String)> = sections
        .iter()
        .map(|s| (s.section_type.as_str().to_string(), s.section_number, s.lyrics.clone()))
        .collect();
    let source_hash = content_hash(&title, &section_parts, &arrangement);

    Ok(MappedSong {
        guid: song.guid.clone(),
        title,
        title_fold,
        sections,
        arrangement_source_indexes,
        arrangement,
        source_hash,
    })
}

/// Only an explicit tag labels a stanza; with no tag it is a numbered verse.
/// Numeric codes were read from the real export (1 sits on refrain lines, 2 on a
/// bridge-like line); anything else is kept as `Other("tag-N")` rather than guessed.
fn section_type_for_tag(tag: Option<&str>) -> SectionType {
    match tag.map(str::trim) {
        None | Some("") | Some("0") => SectionType::Verse,
        Some("1") => SectionType::Chorus,
        Some("2") => SectionType::Bridge,
        Some(word) if word.chars().all(|c| c.is_ascii_digit()) => SectionType::Other(format!("tag-{word}")),
        Some(word) => {
            let lower = word.to_lowercase().replace([' ', '-'], "_");
            match lower.as_str() {
                "verse" | "chorus" | "bridge" | "pre_chorus" | "prechorus" | "tag" | "intro" | "outro" => {
                    SectionType::from_str(if lower == "prechorus" { "pre_chorus" } else { &lower })
                }
                _ => SectionType::Other(lower),
            }
        }
    }
}

/// Stable hash of a song's content (title, sections in order, play order).
/// The same function hashes what Rhema holds in its database, so a song edited in
/// Rhema since the last import is detected by comparing against `source_hash`.
pub fn content_hash(title: &str, sections: &[(String, i32, String)], arrangement: &[usize]) -> String {
    // FNV-1a 64-bit: no crypto dependency needed, collisions only cost a missed warning.
    let mut hash: u64 = 0xcbf29ce484222325;
    let mut feed = |s: &str| {
        for b in s.as_bytes() {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(0x100000001b3);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(0x100000001b3);
    };
    feed(title);
    for (ty, num, lyrics) in sections {
        feed(ty);
        feed(&num.to_string());
        feed(lyrics);
    }
    feed("|");
    for a in arrangement {
        feed(&a.to_string());
    }
    format!("{hash:016x}")
}

pub fn load_videopsalm_source(path: &Path) -> Result<LoadedSource> {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
    match ext.as_str() {
        "json" => load_json_source(path),
        "vpagd" | "vpc" => load_zip_source(path),
        _ => Err(SongsError::InvalidInput(format!("Unsupported import format: .{ext}. Use .vpagd, .vpc, or .json"))),
    }
}

fn load_json_source(path: &Path) -> Result<LoadedSource> {
    let mut input = String::new();
    File::open(path)?.read_to_string(&mut input)?;
    let raw = parse_song_json_tolerant(&input)?;
    let parsed = ParsedSong {
        guid: raw.guid.clone(),
        title: raw.title.clone().unwrap_or_default(),
        verses: raw.verses.iter().map(|v| ParsedVerse { id: v.id, tag: v.tag.as_ref().map(|t| t.as_label()), text: v.text.clone() }).collect(),
        source_name: path.file_name().and_then(|s| s.to_str()).unwrap_or("song.json").to_string(),
    };
    let mut issues = Vec::new();
    let mut songs = Vec::new();
    match map_song(&parsed) {
        Ok(mapped) => songs.push(mapped),
        Err(e) => issues.push(SongImportIssue { source_name: parsed.source_name, identifier: parsed.guid, reason: e.to_string() }),
    }
    Ok(LoadedSource { songs, issues })
}

fn load_zip_source(path: &Path) -> Result<LoadedSource> {
    let file = File::open(path)?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| SongsError::InvalidInput(format!("Could not read VideoPsalm archive: {e}")))?;
    let mut songs = Vec::new();
    let mut issues = Vec::new();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| SongsError::InvalidInput(format!("Could not read archive entry: {e}")))?;
        let name = entry.name().to_string();
        let lower = name.to_lowercase();
        if !lower.starts_with("song_") || !lower.ends_with(".json") {
            continue;
        }
        // skip songbook files just in case
        if lower.starts_with("songbook_") { continue; }

        let mut content = String::new();
        if let Err(e) = entry.read_to_string(&mut content) {
            issues.push(SongImportIssue { source_name: name, identifier: None, reason: format!("Could not read entry: {e}") });
            continue;
        }
        match parse_song_json_tolerant(&content) {
            Ok(raw) => {
                let parsed = ParsedSong {
                    guid: raw.guid.clone(),
                    title: raw.title.clone().unwrap_or_default(),
                    verses: raw.verses.iter().map(|v| ParsedVerse { id: v.id, tag: v.tag.as_ref().map(|t| t.as_label()), text: v.text.clone() }).collect(),
                    source_name: name.clone(),
                };
                match map_song(&parsed) {
                    Ok(mapped) => songs.push(mapped),
                    Err(e) => issues.push(SongImportIssue { source_name: name, identifier: raw.guid, reason: e.to_string() }),
                }
            }
            Err(e) => {
                issues.push(SongImportIssue { source_name: name, identifier: None, reason: e.to_string() });
            }
        }
    }

    if songs.is_empty() && issues.is_empty() {
        return Err(SongsError::InvalidInput("No VideoPsalm songs were found in this file. If it is password-protected or a newer export format, re-export as a VideoPsalm .vpagd or .json file.".to_string()));
    }
    Ok(LoadedSource { songs, issues })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_non_strict_videopsalm_song_json() {
        let input = "{\nGuid: \"abc\",\nText: \"Song\",\nVerses: [{\nTag: \"\",\nID: 0,\nText: \"Line 1\nLine 2\",\n}]\n}";
        let song = parse_song_json_tolerant(input).unwrap();
        assert_eq!(song.guid.as_deref(), Some("abc"));
        assert_eq!(song.verses[0].text, "Line 1\nLine 2");
    }

    #[test]
    fn normalizes_title_and_strips_inline_font_tags() {
        assert_eq!(normalize_title("  <fCandara>Ọlọrun Agbára</f>  "), "Ọlọrun Agbára");
    }

    #[test]
    fn folds_diacritics_for_search() {
        assert_eq!(fold_for_search("Ọlọrun ńlá"), "olorun nla");
    }

    #[test]
    fn keeps_repeated_sections_in_source_order() {
        let song = ParsedSong {
            guid: Some("g".into()),
            title: "T".into(),
            verses: vec![
                ParsedVerse { id: Some(1), tag: None, text: "v1".into() },
                ParsedVerse { id: Some(2), tag: None, text: "chorus".into() },
                ParsedVerse { id: Some(1), tag: None, text: "v1".into() },
                ParsedVerse { id: Some(2), tag: None, text: "chorus".into() },
            ],
            source_name: "Song_1.json".into(),
        };
        let mapped = map_song(&song).unwrap();
        assert_eq!(mapped.arrangement_source_indexes, vec![0, 1, 0, 1]);
        assert_eq!(mapped.sections.len(), 2);
    }

    #[test]
    fn bad_song_reports_and_continues() {
        let mut good = Vec::new();
        let mut issues = Vec::new();
        let inputs = vec![
            ("Song_0.json".to_string(), "{Guid: \"g1\", Text: \"Ok\", Verses: [{ID:0, Text:\"A\"}]}".to_string()),
            ("Song_1.json".to_string(), "{Guid: \"g2\", Text: ".to_string()),
        ];
        for (name, content) in inputs {
            match parse_song_json_tolerant(&content) {
                Ok(raw) => {
                    let parsed = ParsedSong { guid: raw.guid.clone(), title: raw.title.clone().unwrap_or_default(), verses: raw.verses.iter().map(|v| ParsedVerse { id: v.id, tag: v.tag.as_ref().map(|t| t.as_label()), text: v.text.clone() }).collect(), source_name: name.clone() };
                    match map_song(&parsed) { Ok(m) => good.push(m), Err(e) => issues.push((name, e.to_string())) }
                }
                Err(e) => issues.push((name, e.to_string())),
            }
        }
        assert_eq!(good.len(), 1);
        assert_eq!(issues.len(), 1);
    }

    #[test]
    fn reads_zip_vpagd_song_entries() {
        use std::io::Write;

        let path = std::env::temp_dir().join(format!(
            "rhema-videopsalm-test-{}-{}.vpagd",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let file = File::create(&path).unwrap();
        let mut archive = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();

        archive.start_file("Version.json", options).unwrap();
        archive.write_all(b"{\"Version\":1}").unwrap();
        archive.start_file("Song_0.json", options).unwrap();
        archive
            .write_all(br#"{"Guid":"g1","Text":"Good Song","Verses":[{"ID":0,"Text":"Line 1"}]}"#)
            .unwrap();
        archive.start_file("SongBook_0.json", options).unwrap();
        archive.write_all(br#"{"Text":"Ignored"}"#).unwrap();
        archive.start_file("Song_1.json", options).unwrap();
        archive.write_all(br#"{"Guid":"g2","Text":"#).unwrap();
        archive.finish().unwrap();

        let loaded = load_videopsalm_source(&path).unwrap();
        assert_eq!(loaded.songs.len(), 1);
        assert_eq!(loaded.songs[0].guid.as_deref(), Some("g1"));
        assert_eq!(loaded.songs[0].title, "Good Song");
        assert_eq!(loaded.issues.len(), 1);
        assert_eq!(loaded.issues[0].source_name, "Song_1.json");

        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn real_sample_file_loads_when_env_var_set() {
        let Ok(path) = std::env::var("VIDEOPSALM_SAMPLE") else { return; };
        let loaded = load_videopsalm_source(Path::new(&path)).unwrap();
        eprintln!("songs={} issues={}", loaded.songs.len(), loaded.issues.len());
        for i in &loaded.issues { eprintln!("issue: {} {}", i.source_name, i.reason); }
        assert_eq!(loaded.songs.len() + loaded.issues.len(), 82);
        assert!(loaded.songs.iter().all(|s| !s.title.is_empty() && !s.sections.is_empty()));
        assert!(loaded.songs.iter().all(|s| s.guid.is_some()));
    }

    fn parse_and_map(json: &str) -> MappedSong {
        let raw = parse_song_json_tolerant(json).unwrap();
        let parsed = ParsedSong {
            guid: raw.guid.clone(),
            title: raw.title.clone().unwrap_or_default(),
            verses: raw.verses.iter().map(|v| ParsedVerse { id: v.id, tag: v.tag.as_ref().map(|t| t.as_label()), text: v.text.clone() }).collect(),
            source_name: "t.json".into(),
        };
        map_song(&parsed).unwrap()
    }

    #[test]
    fn integer_tags_parse_and_label_sections() {
        // Shape seen in the real export: Tag is a number, the verse before has no ID.
        let m = parse_and_map(
            "{Guid:\"g\",Verses:[{\nText:\"one\"},{ID:2,\nText:\"two\"},{Tag:1,ID:0,\nText:\"sing it\"},{Tag:2,ID:0,\nText:\"bridge words\"}],\nText:\"T\"}",
        );
        let kinds: Vec<(String, i32)> = m.sections.iter().map(|s| (s.section_type.as_str().to_string(), s.section_number)).collect();
        assert_eq!(kinds, vec![("verse".into(), 1), ("verse".into(), 2), ("chorus".into(), 1), ("bridge".into(), 1)]);
    }

    #[test]
    fn same_id_with_different_text_is_not_a_repeat() {
        // Song_70 in the real export has two different verses that both carry ID:0.
        let m = parse_and_map(
            "{Guid:\"g\",Verses:[{Tag:2,ID:0,\nText:\"bridge words\"},{Tag:1,ID:0,\nText:\"chorus words\"}],\nText:\"T\"}",
        );
        assert_eq!(m.sections.len(), 2, "no verse text may be dropped");
        assert_eq!(m.arrangement, vec![0, 1]);
    }

    #[test]
    fn repeated_chorus_gets_unique_numbers_and_single_section() {
        let m = parse_and_map(
            "{Guid:\"g\",Verses:[{ID:1,\nText:\"v\"},{Tag:1,ID:0,\nText:\"c1\"},{ID:2,\nText:\"v2\"},{Tag:1,ID:0,\nText:\"c2\"}],\nText:\"T\"}",
        );
        let nums: Vec<(String, i32)> = m.sections.iter().map(|s| (s.section_type.as_str().to_string(), s.section_number)).collect();
        // two different choruses must not collide on (type, number)
        assert_eq!(nums, vec![("verse".into(), 1), ("chorus".into(), 1), ("verse".into(), 2), ("chorus".into(), 2)]);
    }

    #[test]
    fn song_without_lyrics_is_reported_not_imported() {
        let path = std::env::temp_dir().join(format!("rhema-vp-empty-{}.json", std::process::id()));
        std::fs::write(&path, "{Guid:\"g\",Verses:[{\nText:\"  \"}],\nText:\"Blank\"}").unwrap();
        let loaded = load_videopsalm_source(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert!(loaded.songs.is_empty());
        assert_eq!(loaded.issues.len(), 1);
        assert!(loaded.issues[0].reason.to_lowercase().contains("no lyrics"));
    }
}
