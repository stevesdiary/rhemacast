use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Song {
    pub id: i64,
    pub title: String,
    pub author: Option<String>,
    pub composer: Option<String>,
    pub copyright: Option<String>,
    pub ccli_number: Option<String>,
    pub themes: Vec<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub source_id: Option<String>,
    #[serde(default)]
    pub source_hash: Option<String>,
    #[serde(default)]
    pub title_fold: String,
    #[serde(default)]
    pub imported_at: Option<String>,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SongSection {
    pub id: i64,
    pub song_id: i64,
    pub section_type: SectionType,
    pub section_number: i32,
    pub lyrics: String,
    pub order_index: i32,
    #[serde(default)]
    pub lyrics_fold: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SongArrangementEntry {
    pub id: i64,
    pub song_id: i64,
    pub section_id: i64,
    pub position: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SectionType {
    Verse,
    Chorus,
    Bridge,
    PreChorus,
    Tag,
    Intro,
    Outro,
    Other(String),
}

impl std::str::FromStr for SectionType {
    type Err = std::convert::Infallible;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Ok(match s.to_lowercase().as_str() {
            "verse" => SectionType::Verse,
            "chorus" => SectionType::Chorus,
            "bridge" => SectionType::Bridge,
            "pre_chorus" => SectionType::PreChorus,
            "tag" => SectionType::Tag,
            "intro" => SectionType::Intro,
            "outro" => SectionType::Outro,
            other => SectionType::Other(other.to_string()),
        })
    }
}

impl SectionType {
    pub fn as_str(&self) -> &str {
        match self {
            SectionType::Verse => "verse",
            SectionType::Chorus => "chorus",
            SectionType::Bridge => "bridge",
            SectionType::PreChorus => "pre_chorus",
            SectionType::Tag => "tag",
            SectionType::Intro => "intro",
            SectionType::Outro => "outro",
            SectionType::Other(s) => s,
        }
    }

    #[allow(clippy::should_implement_trait)]
    pub fn from_str(s: &str) -> Self {
        <Self as std::str::FromStr>::from_str(s).unwrap_or(SectionType::Verse)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SongWithSections {
    pub song: Song,
    pub sections: Vec<SongSection>,
    #[serde(default)]
    pub arrangement: Vec<SongArrangementEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub total: usize,
    pub new_count: usize,
    pub changed_count: usize,
    pub unchanged_count: usize,
    pub edited_in_rhema_count: usize,
    pub failed_count: usize,
    pub items: Vec<ImportPreviewItem>,
    pub issues: Vec<ImportIssue>,
    /// Titles of the first few songs in the file, for a quick sanity check.
    pub sample_titles: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreviewItem {
    pub source_id: Option<String>,
    pub title: String,
    /// One of: "new", "changed", "unchanged", "edited_in_rhema".
    pub status: String,
    /// New, but Rhema already has a song with exactly this title.
    pub title_match: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportIssue {
    pub source_name: String,
    pub source_id: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportDecisions {
    pub confirm_apply: bool,
    /// What to do, by `source_id`, with a song that clashes with one in Rhema.
    /// Unlisted: a changed song replaces, a same-title new song is kept beside.
    #[serde(default)]
    pub choices: std::collections::HashMap<String, Choice>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Choice {
    KeepBoth,
    Replace,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub backup_path: Option<String>,
    pub total: usize,
    pub imported: usize,
    pub updated: usize,
    pub skipped: usize,
    pub failed: usize,
    pub issues: Vec<ImportIssue>,
    /// Titles of newly imported songs that share a title with a song already in Rhema.
    pub possible_duplicates: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchSongRow {
    pub song_id: i64,
    pub title: String,
    pub author: Option<String>,
    pub section_type: String,
    pub section_number: i32,
    pub lyrics: String,
    pub rank: f64,
    pub phrase_match: bool,
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ui_payloads_without_import_fields_still_deserialize() {
        // Exactly what the frontend sent before the import feature existed.
        let song: Song = serde_json::from_str(
            r#"{"id":0,"title":"T","author":null,"composer":null,"copyright":null,"ccli_number":null,"themes":[]}"#,
        )
        .unwrap();
        assert!(song.source.is_none() && song.title_fold.is_empty() && song.updated_at.is_empty());
        let sec: SongSection = serde_json::from_str(
            r#"{"id":0,"song_id":0,"section_type":"verse","section_number":1,"lyrics":"x","order_index":1}"#,
        )
        .unwrap();
        assert!(sec.lyrics_fold.is_empty());
    }
}
