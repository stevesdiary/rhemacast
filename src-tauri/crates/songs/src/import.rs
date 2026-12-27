//! Preview and apply a loaded VideoPsalm songbook against the songs database.
//!
//! Songs are keyed by `(source = "videopsalm", source_id = Guid)`. Re-importing
//! overwrites songs VideoPsalm changed, never deletes songs missing from the file,
//! and flags songs edited in Rhema since the last import.

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};

use crate::db::SongsDb;
use crate::error::{Result, SongsError};
use crate::models::{
    Choice, ImportDecisions, ImportIssue, ImportPreview, ImportPreviewItem, ImportReport,
};
use crate::videopsalm::{content_hash, fold_for_search, LoadedSource, MappedSong};

pub const SOURCE_VIDEOPSALM: &str = "videopsalm";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Status {
    New,
    Changed,
    Unchanged,
    EditedInRhema,
}

impl Status {
    fn label(self) -> &'static str {
        match self {
            Status::New => "new",
            Status::Changed => "changed",
            Status::Unchanged => "unchanged",
            Status::EditedInRhema => "edited_in_rhema",
        }
    }
}

struct Planned<'a> {
    song: &'a MappedSong,
    source_id: String,
    status: Status,
    existing_id: Option<i64>,
    /// For a new song: one already in Rhema under exactly the same title.
    title_match: Option<i64>,
    /// Another song earlier in the same file has this song's VideoPsalm ID (different text).
    shares_id_with_earlier: bool,
}

struct Plan<'a> {
    songs: Vec<Planned<'a>>,
    issues: Vec<ImportIssue>,
    /// Exact copies of an earlier song in the same file; nothing to do for them.
    identical_copies: usize,
}

fn source_id_for(song: &MappedSong) -> String {
    match song.guid.as_deref().map(str::trim) {
        Some(g) if !g.is_empty() => g.to_string(),
        // No Guid in the file: fall back to the title so a re-import still matches.
        _ => format!("title:{}", song.title_fold),
    }
}

/// Hash of what Rhema holds for a song right now, computed like `MappedSong::source_hash`.
fn stored_content_hash(conn: &Connection, song_id: i64) -> Result<String> {
    let song = SongsDb::get_song_row(conn, song_id)?
        .ok_or_else(|| SongsError::NotFound(song_id.to_string()))?;
    let sections = SongsDb::get_sections_for_song(conn, song_id)?;
    let arrangement = SongsDb::get_arrangement_for_song(conn, song_id)?;
    let parts: Vec<(String, i32, String)> = sections
        .iter()
        .map(|s| (s.section_type.as_str().to_string(), s.section_number, s.lyrics.clone()))
        .collect();
    let order: Vec<usize> = arrangement
        .iter()
        .filter_map(|a| sections.iter().position(|s| s.id == a.section_id))
        .collect();
    Ok(content_hash(&song.title, &parts, &order))
}

fn plan<'a>(conn: &Connection, source: &'a LoadedSource) -> Result<Plan<'a>> {
    let mut planned = Vec::with_capacity(source.songs.len());
    let issues: Vec<ImportIssue> = source
        .issues
        .iter()
        .map(|i| ImportIssue {
            source_name: i.source_name.clone(),
            source_id: i.identifier.clone(),
            message: i.reason.clone(),
        })
        .collect();
    // base VideoPsalm id -> content hashes already seen for it in this file
    let mut seen_ids: HashMap<String, Vec<&str>> = HashMap::new();
    let mut identical_copies = 0usize;

    for song in &source.songs {
        let base_id = source_id_for(song);
        let earlier = seen_ids.entry(base_id.clone()).or_default();
        if earlier.contains(&song.source_hash.as_str()) {
            identical_copies += 1;
            continue;
        }
        // Real exports reuse one ID for two slightly different songs. Keep both:
        // the later one gets a stable derived id so re-importing still matches it.
        let shares_id_with_earlier = !earlier.is_empty();
        let source_id = if shares_id_with_earlier {
            format!("{base_id}#{}", earlier.len() + 1)
        } else {
            base_id
        };
        earlier.push(song.source_hash.as_str());
        let existing: Option<(i64, Option<String>)> = conn
            .query_row(
                "SELECT id, source_hash FROM songs WHERE source = ?1 AND source_id = ?2",
                params![SOURCE_VIDEOPSALM, source_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (status, existing_id) = match existing {
            None => (Status::New, None),
            Some((id, stored_hash)) => {
                let edited = stored_content_hash(conn, id)? != stored_hash.unwrap_or_default();
                let status = if stored_hash_matches(conn, id, song)? {
                    Status::Unchanged
                } else if edited {
                    Status::EditedInRhema
                } else {
                    Status::Changed
                };
                (status, Some(id))
            }
        };
        planned.push(Planned { song, source_id, status, existing_id, title_match: None, shares_id_with_earlier });
    }
    match_titles(conn, &mut planned)?;
    Ok(Plan { songs: planned, issues, identical_copies })
}

/// Ignores case and spacing, not tone marks: "exactly the same title".
fn title_key(title: &str) -> String {
    title.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// Pair each new song with a song of the same title. A song the file already
/// refers to by ID, or one already paired, is not offered again.
fn match_titles(conn: &Connection, planned: &mut [Planned<'_>]) -> Result<()> {
    let mut taken: std::collections::HashSet<i64> = planned.iter().filter_map(|p| p.existing_id).collect();
    let mut by_title: HashMap<String, Vec<i64>> = HashMap::new();
    let mut stmt = conn.prepare("SELECT id, title FROM songs ORDER BY id")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (id, title) = row?;
        by_title.entry(title_key(&title)).or_default().push(id);
    }
    for p in planned.iter_mut().filter(|p| p.status == Status::New) {
        p.title_match = by_title
            .get(&title_key(&p.song.title))
            .and_then(|ids| ids.iter().copied().find(|id| !taken.contains(id)));
        taken.extend(p.title_match);
    }
    Ok(())
}

impl Planned<'_> {
    fn choice(&self, decisions: &ImportDecisions) -> Choice {
        decisions.choices.get(&self.source_id).copied().unwrap_or(match self.status {
            Status::New => Choice::KeepBoth,
            _ => Choice::Replace,
        })
    }

    /// Whether writing this song would destroy one already in Rhema.
    fn overwrites(&self, decisions: &ImportDecisions) -> bool {
        let clashes = match self.status {
            Status::Changed | Status::EditedInRhema => true,
            Status::New => self.title_match.is_some(),
            Status::Unchanged => false,
        };
        clashes && self.choice(decisions) == Choice::Replace
    }
}

/// True when VideoPsalm's version equals the one we imported last time.
fn stored_hash_matches(conn: &Connection, id: i64, song: &MappedSong) -> Result<bool> {
    let stored: Option<String> = conn.query_row("SELECT source_hash FROM songs WHERE id = ?1", [id], |r| r.get(0))?;
    Ok(stored.as_deref() == Some(song.source_hash.as_str()))
}

fn write_song(conn: &Connection, existing_id: Option<i64>, song: &MappedSong, source_id: &str) -> Result<()> {
    let song_id = match existing_id {
        Some(id) => {
            conn.execute(
                "UPDATE songs SET title = ?1, title_fold = ?2, source_hash = ?3, imported_at = datetime('now'), updated_at = datetime('now') WHERE id = ?4",
                params![song.title, song.title_fold, song.source_hash, id],
            )?;
            conn.execute("DELETE FROM song_arrangement WHERE song_id = ?1", [id])?;
            conn.execute("DELETE FROM song_sections WHERE song_id = ?1", [id])?;
            id
        }
        None => {
            conn.execute(
                "INSERT INTO songs (title, themes, source, source_id, source_hash, title_fold, imported_at)
                 VALUES (?1, '[]', ?2, ?3, ?4, ?5, datetime('now'))",
                params![song.title, SOURCE_VIDEOPSALM, source_id, song.source_hash, song.title_fold],
            )?;
            conn.last_insert_rowid()
        }
    };

    let mut section_ids = Vec::with_capacity(song.sections.len());
    for (idx, sec) in song.sections.iter().enumerate() {
        conn.execute(
            "INSERT INTO song_sections (song_id, section_type, section_number, lyrics, order_index, lyrics_fold)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                song_id,
                sec.section_type.as_str(),
                sec.section_number,
                sec.lyrics,
                idx as i32,
                fold_for_search(&sec.lyrics)
            ],
        )?;
        section_ids.push(conn.last_insert_rowid());
    }
    for (pos, section_index) in song.arrangement.iter().enumerate() {
        let section_id = section_ids
            .get(*section_index)
            .ok_or_else(|| SongsError::InvalidInput("Play order points at a missing section".to_string()))?;
        conn.execute(
            "INSERT INTO song_arrangement (song_id, section_id, position) VALUES (?1, ?2, ?3)",
            params![song_id, section_id, pos as i32],
        )?;
    }
    SongsDb::refresh_song_fts(conn, song_id)?;
    Ok(())
}

impl SongsDb {
    /// Read-only: classify every song in the file as new / changed / unchanged / edited in Rhema.
    pub fn preview_videopsalm_import(&self, source: &LoadedSource) -> Result<ImportPreview> {
        let conn = self.conn.lock().unwrap();
        let Plan { songs: planned, issues, identical_copies } = plan(&conn, source)?;
        let mut preview = ImportPreview {
            total: planned.len() + identical_copies,
            new_count: 0,
            changed_count: 0,
            unchanged_count: identical_copies,
            edited_in_rhema_count: 0,
            failed_count: issues.len(),
            items: Vec::with_capacity(planned.len()),
            issues,
            sample_titles: planned.iter().take(3).map(|p| p.song.title.clone()).collect(),
        };
        for p in &planned {
            match p.status {
                Status::New => preview.new_count += 1,
                Status::Changed => preview.changed_count += 1,
                Status::Unchanged => preview.unchanged_count += 1,
                Status::EditedInRhema => preview.edited_in_rhema_count += 1,
            }
            preview.items.push(ImportPreviewItem {
                source_id: Some(p.source_id.clone()),
                title: p.song.title.clone(),
                status: p.status.label().to_string(),
                title_match: p.title_match.is_some(),
            });
        }
        Ok(preview)
    }

    /// How many songs already in Rhema these decisions would overwrite.
    pub fn count_videopsalm_overwrites(&self, source: &LoadedSource, decisions: &ImportDecisions) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        Ok(plan(&conn, source)?.songs.iter().filter(|p| p.overwrites(decisions)).count())
    }

    /// Import new songs and overwrite songs VideoPsalm changed. Overwriting needs
    /// `decisions.confirm_apply`. One transaction per song: a bad song is reported
    /// and the rest continue. Songs missing from the file are never deleted.
    pub fn apply_videopsalm_import(
        &self,
        source: &LoadedSource,
        decisions: &ImportDecisions,
        on_progress: &mut dyn FnMut(usize, usize),
    ) -> Result<ImportReport> {
        let mut conn = self.conn.lock().unwrap();
        let Plan { songs: planned, mut issues, identical_copies } = plan(&conn, source)?;

        let overwrites = planned.iter().filter(|p| p.overwrites(decisions)).count();
        if overwrites > 0 && !decisions.confirm_apply {
            return Err(SongsError::InvalidInput(format!(
                "{overwrites} song(s) in Rhema would be overwritten. Confirm to continue."
            )));
        }

        let existing_titles: HashMap<String, ()> = {
            let mut stmt = conn.prepare("SELECT title_fold FROM songs")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            rows.collect::<std::result::Result<Vec<_>, _>>()?.into_iter().map(|t| (t, ())).collect()
        };

        let total = planned.len();
        let mut report = ImportReport {
            backup_path: None,
            total: total + identical_copies,
            imported: 0,
            updated: 0,
            skipped: identical_copies,
            failed: 0,
            issues: Vec::new(),
            possible_duplicates: Vec::new(),
        };

        for (i, p) in planned.iter().enumerate() {
            on_progress(i + 1, total);
            if p.status == Status::Unchanged {
                report.skipped += 1;
                continue;
            }
            let replacing = p.overwrites(decisions);
            let result = (|| -> Result<()> {
                let tx = conn.transaction()?;
                let target = match (p.status, replacing) {
                    (Status::New, true) => {
                        // Link the replaced song to the file, so importing again matches it.
                        tx.execute(
                            "UPDATE songs SET source = ?1, source_id = ?2 WHERE id = ?3",
                            params![SOURCE_VIDEOPSALM, p.source_id, p.title_match],
                        )?;
                        p.title_match
                    }
                    (Status::New, false) => None,
                    (_, true) => p.existing_id,
                    (_, false) => {
                        // The old song stays, as one of Rhema's own.
                        tx.execute(
                            "UPDATE songs SET source = NULL, source_id = NULL, source_hash = NULL WHERE id = ?1",
                            params![p.existing_id],
                        )?;
                        None
                    }
                };
                write_song(&tx, target, p.song, &p.source_id)?;
                tx.commit()?;
                Ok(())
            })();
            match result {
                Ok(()) if replacing => report.updated += 1,
                Ok(()) => {
                    report.imported += 1;
                    if p.status != Status::New
                        || p.shares_id_with_earlier
                        || existing_titles.contains_key(&p.song.title_fold)
                    {
                        report.possible_duplicates.push(p.song.title.clone());
                    }
                }
                Err(e) => issues.push(ImportIssue {
                    source_name: p.song.title.clone(),
                    source_id: Some(p.source_id.clone()),
                    message: e.to_string(),
                }),
            }
        }

        report.failed = issues.len();
        report.issues = issues;
        Ok(report)
    }
}

/// Shared fixture for tests in other modules.
#[cfg(test)]
pub(crate) mod tests_support {
    use crate::models::SectionType;
    use crate::videopsalm::{content_hash, LoadedSource, MappedSection, MappedSong};

    pub fn one_song_source() -> LoadedSource {
        let sections = vec![MappedSection { section_type: SectionType::Verse, section_number: 1, lyrics: "imported words".into(), source_index: 0 }];
        let parts = vec![("verse".to_string(), 1, "imported words".to_string())];
        LoadedSource {
            songs: vec![MappedSong {
                guid: Some("stamp-guid".into()),
                title: "Imported".into(),
                title_fold: "imported".into(),
                sections,
                arrangement_source_indexes: vec![0],
                arrangement: vec![0],
                source_hash: content_hash("Imported", &parts, &[0]),
            }],
            issues: vec![],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::videopsalm::{content_hash, LoadedSource, MappedSection, MappedSong, SongImportIssue};
    use crate::models::SectionType;

    fn temp_db(tag: &str) -> SongsDb {
        let path = std::env::temp_dir().join(format!("rhema-import-{}-{}-{:?}.db", tag, std::process::id(), std::thread::current().id()));
        let _ = std::fs::remove_file(&path);
        let db = SongsDb::open_writable(&path).unwrap();
        db.init_schema().unwrap();
        db
    }

    fn mapped(guid: &str, title: &str, verses: &[&str], play: &[usize]) -> MappedSong {
        let sections: Vec<MappedSection> = verses
            .iter()
            .enumerate()
            .map(|(i, v)| MappedSection { section_type: SectionType::Verse, section_number: i as i32 + 1, lyrics: v.to_string(), source_index: i })
            .collect();
        let parts: Vec<(String, i32, String)> = sections.iter().map(|s| ("verse".to_string(), s.section_number, s.lyrics.clone())).collect();
        MappedSong {
            guid: Some(guid.to_string()),
            title: title.to_string(),
            title_fold: crate::videopsalm::fold_for_search(title),
            arrangement_source_indexes: play.to_vec(),
            arrangement: play.to_vec(),
            source_hash: content_hash(title, &parts, play),
            sections,
        }
    }

    fn source(songs: Vec<MappedSong>) -> LoadedSource {
        LoadedSource { songs, issues: vec![] }
    }

    fn apply(db: &SongsDb, src: &LoadedSource, confirm: bool) -> Result<ImportReport> {
        db.apply_videopsalm_import(src, &ImportDecisions { confirm_apply: confirm, ..Default::default() }, &mut |_, _| {})
    }

    #[test]
    fn import_upserts_by_source_guid_without_duplicates() {
        let db = temp_db("upsert");
        let src = source(vec![mapped("g1", "One", &["a", "b"], &[0, 1, 0]), mapped("g2", "Two", &["c"], &[0])]);
        let r1 = apply(&db, &src, false).unwrap();
        assert_eq!((r1.imported, r1.updated, r1.skipped), (2, 0, 0));
        let r2 = apply(&db, &src, false).unwrap();
        assert_eq!((r2.imported, r2.updated, r2.skipped), (0, 0, 2));
        assert_eq!(db.count_songs().unwrap(), 2);
    }

    #[test]
    fn repeats_are_stored_as_arrangement_not_copies() {
        let db = temp_db("arr");
        apply(&db, &source(vec![mapped("g1", "One", &["verse", "chorus"], &[0, 1, 0, 1])]), false).unwrap();
        let song = db.list_songs().unwrap().remove(0);
        let full = db.get_song(song.id).unwrap().unwrap();
        assert_eq!(full.sections.len(), 2);
        let order: Vec<i64> = full.arrangement.iter().map(|a| a.section_id).collect();
        assert_eq!(order, vec![full.sections[0].id, full.sections[1].id, full.sections[0].id, full.sections[1].id]);
    }

    #[test]
    fn preview_reports_new_changed_unchanged_and_edited_in_rhema() {
        let db = temp_db("preview");
        let initial = source(vec![
            mapped("same", "Same", &["x"], &[0]),
            mapped("chg", "Changes", &["old"], &[0]),
            mapped("edit", "Edited", &["orig"], &[0]),
        ]);
        apply(&db, &initial, false).unwrap();

        // Church edits one song inside Rhema.
        let id = db.list_songs().unwrap().into_iter().find(|s| s.source_id.as_deref() == Some("edit")).unwrap().id;
        let full = db.get_song(id).unwrap().unwrap();
        db.update_section_lyrics(full.sections[0].id, "edited in rhema").unwrap();

        let next = source(vec![
            mapped("same", "Same", &["x"], &[0]),
            mapped("chg", "Changes", &["new"], &[0]),
            mapped("edit", "Edited", &["from videopsalm"], &[0]),
            mapped("fresh", "Fresh", &["f"], &[0]),
        ]);
        let p = db.preview_videopsalm_import(&next).unwrap();
        assert_eq!((p.total, p.new_count, p.changed_count, p.unchanged_count, p.edited_in_rhema_count), (4, 1, 1, 1, 1));
        let edited = p.items.iter().find(|i| i.status == "edited_in_rhema").unwrap();
        assert_eq!(edited.title, "Edited");
        // preview writes nothing
        assert_eq!(db.count_songs().unwrap(), 3);
    }

    #[test]
    fn overwrite_requires_confirm_and_then_replaces_text() {
        let db = temp_db("confirm");
        apply(&db, &source(vec![mapped("g", "T", &["old"], &[0])]), false).unwrap();
        let changed = source(vec![mapped("g", "T", &["new"], &[0])]);
        assert!(apply(&db, &changed, false).is_err(), "must not overwrite without confirmation");
        let id = db.list_songs().unwrap()[0].id;
        assert_eq!(db.get_song(id).unwrap().unwrap().sections[0].lyrics, "old");
        let r = apply(&db, &changed, true).unwrap();
        assert_eq!(r.updated, 1);
        let full = db.get_song(id).unwrap().unwrap();
        assert_eq!(full.sections[0].lyrics, "new");
        // after overwrite the song is no longer "edited in Rhema"
        let p = db.preview_videopsalm_import(&changed).unwrap();
        assert_eq!(p.unchanged_count, 1);
    }

    #[test]
    fn rhema_edit_is_kept_when_videopsalm_unchanged() {
        let db = temp_db("keepedit");
        let src = source(vec![mapped("g", "T", &["orig"], &[0])]);
        apply(&db, &src, false).unwrap();
        let id = db.list_songs().unwrap()[0].id;
        let sec = db.get_song(id).unwrap().unwrap().sections[0].id;
        db.update_section_lyrics(sec, "my edit").unwrap();
        let r = apply(&db, &src, true).unwrap();
        assert_eq!((r.updated, r.skipped), (0, 1));
        assert_eq!(db.get_song(id).unwrap().unwrap().sections[0].lyrics, "my edit");
    }

    fn choose(db: &SongsDb, src: &LoadedSource, id: &str, choice: Choice) -> Result<ImportReport> {
        let decisions = ImportDecisions { confirm_apply: true, choices: [(id.to_string(), choice)].into() };
        db.apply_videopsalm_import(src, &decisions, &mut |_, _| {})
    }

    fn lyrics(db: &SongsDb) -> Vec<String> {
        let mut all: Vec<String> = db.list_songs().unwrap().iter()
            .map(|s| db.get_song(s.id).unwrap().unwrap().sections[0].lyrics.clone())
            .collect();
        all.sort();
        all
    }

    #[test]
    fn same_title_can_replace_the_song_already_there() {
        let db = temp_db("title-replace");
        apply(&db, &source(vec![mapped("a", "Amazing Grace", &["old"], &[0])]), false).unwrap();
        let id = db.list_songs().unwrap()[0].id;
        let src = source(vec![mapped("b", "amazing  grace", &["new"], &[0])]);
        assert!(db.preview_videopsalm_import(&src).unwrap().items[0].title_match);

        let unconfirmed = ImportDecisions { confirm_apply: false, choices: [("b".to_string(), Choice::Replace)].into() };
        assert!(db.apply_videopsalm_import(&src, &unconfirmed, &mut |_, _| {}).is_err());

        let r = choose(&db, &src, "b", Choice::Replace).unwrap();
        assert_eq!((r.imported, r.updated), (0, 1));
        assert_eq!(lyrics(&db), vec!["new"]);
        assert_eq!(db.list_songs().unwrap()[0].id, id);
        // Now linked to the imported song: importing again changes nothing.
        assert_eq!(apply(&db, &src, false).unwrap().skipped, 1);
    }

    #[test]
    fn same_title_keeps_both_unless_told_otherwise() {
        let db = temp_db("title-both");
        apply(&db, &source(vec![mapped("a", "Grace", &["old"], &[0])]), false).unwrap();
        apply(&db, &source(vec![mapped("b", "Grace", &["new"], &[0])]), false).unwrap();
        assert_eq!(lyrics(&db), vec!["new", "old"]);
    }

    #[test]
    fn a_changed_song_can_be_kept_alongside_the_one_in_rhema() {
        let db = temp_db("changed-both");
        apply(&db, &source(vec![mapped("a", "Grace", &["old"], &[0])]), false).unwrap();
        let src = source(vec![mapped("a", "Grace", &["new"], &[0])]);
        let r = choose(&db, &src, "a", Choice::KeepBoth).unwrap();
        assert_eq!((r.imported, r.updated), (1, 0));
        assert_eq!(lyrics(&db), vec!["new", "old"]);
        assert_eq!(apply(&db, &src, false).unwrap().skipped, 1);
    }

    #[test]
    fn import_does_not_delete_missing_songs() {
        let db = temp_db("nodelete");
        apply(&db, &source(vec![mapped("a", "A", &["x"], &[0]), mapped("b", "B", &["y"], &[0])]), false).unwrap();
        apply(&db, &source(vec![mapped("a", "A", &["x"], &[0])]), true).unwrap();
        assert_eq!(db.count_songs().unwrap(), 2);
    }

    #[test]
    fn title_match_with_unrelated_song_is_listed_as_possible_duplicate() {
        let db = temp_db("dup");
        db.create_song(
            &crate::models::Song { id: 0, title: "Amazing Grace".into(), author: None, composer: None, copyright: None, ccli_number: None, themes: vec![], source: None, source_id: None, source_hash: None, title_fold: String::new(), imported_at: None, updated_at: String::new() },
            &[],
        ).unwrap();
        let r = apply(&db, &source(vec![mapped("g", "amazing  grace", &["x"], &[0])]), false).unwrap();
        assert_eq!(r.imported, 1);
        assert_eq!(r.possible_duplicates, vec!["amazing  grace".to_string()]);
    }

    #[test]
    fn same_guid_with_different_content_keeps_both_songs_and_flags_duplicate() {
        // The church's real file has two songs sharing one Guid with slightly different text.
        let db = temp_db("dupguid");
        let mut src = source(vec![mapped("g", "First", &["x"], &[0]), mapped("g", "First", &["x edited"], &[0]), mapped("h", "Other", &["z"], &[0])]);
        src.issues.push(SongImportIssue { source_name: "Song_9.json".into(), identifier: None, reason: "broken".into() });
        let r = apply(&db, &src, false).unwrap();
        assert_eq!(r.imported, 3, "no song text may be dropped");
        assert_eq!(r.failed, 1); // only the loader's broken song
        assert_eq!(r.possible_duplicates, vec!["First".to_string()]);
        assert_eq!(db.count_songs().unwrap(), 3);
        // Re-importing the same file is still a no-op.
        let again = apply(&db, &src, false).unwrap();
        assert_eq!((again.imported, again.updated, again.skipped), (0, 0, 3));
        assert_eq!(db.count_songs().unwrap(), 3);
    }

    #[test]
    fn identical_copy_inside_file_is_skipped_not_duplicated() {
        let db = temp_db("identical");
        let src = source(vec![mapped("g", "Same", &["x"], &[0]), mapped("g", "Same", &["x"], &[0])]);
        let r = apply(&db, &src, false).unwrap();
        assert_eq!((r.imported, r.skipped, r.failed), (1, 1, 0));
        assert_eq!(db.count_songs().unwrap(), 1);
    }

    #[test]
    fn backup_snapshot_restores_old_text() {
        let db = temp_db("backup");
        apply(&db, &source(vec![mapped("g", "T", &["old"], &[0])]), false).unwrap();
        let dest = std::env::temp_dir().join(format!("rhema-backup-{}-{:?}.db", std::process::id(), std::thread::current().id()));
        let _ = std::fs::remove_file(&dest);
        db.backup_to(&dest).unwrap();
        apply(&db, &source(vec![mapped("g", "T", &["new"], &[0])]), true).unwrap();
        let restored = SongsDb::open_writable(&dest).unwrap();
        let id = restored.list_songs().unwrap()[0].id;
        assert_eq!(restored.get_song(id).unwrap().unwrap().sections[0].lyrics, "old");
        assert!(db.backup_to(&dest).is_err(), "never overwrite an existing backup");
        std::fs::remove_file(dest).unwrap();
    }

    #[test]
    fn seven_hundred_songs_import_quickly() {
        let db = temp_db("big");
        let songs: Vec<MappedSong> = (0..700).map(|i| mapped(&format!("g{i}"), &format!("Song {i}"), &["a", "b", "c"], &[0, 1, 2, 1])).collect();
        let started = std::time::Instant::now();
        let r = apply(&db, &source(songs), false).unwrap();
        assert_eq!(r.imported, 700);
        assert!(started.elapsed().as_secs() < 20, "took {:?}", started.elapsed());
    }

    #[test]
    fn real_sample_imports_reimports_and_searches_when_env_var_set() {
        let Ok(path) = std::env::var("VIDEOPSALM_SAMPLE") else { return; };
        let db = temp_db("real");
        let src = crate::videopsalm::load_videopsalm_source(std::path::Path::new(&path)).unwrap();
        let first = apply(&db, &src, false).unwrap();
        eprintln!("first import: imported={} failed={}", first.imported, first.failed);
        for i in &first.issues { eprintln!("issue: {} / {:?} / {}", i.source_name, i.source_id, i.message); }
        assert_eq!(first.imported + first.failed + first.skipped, 82);
        assert_eq!(db.count_songs().unwrap() as usize, first.imported);

        // Same file again: nothing new, nothing overwritten, no duplicates.
        let again = apply(&db, &src, false).unwrap();
        assert_eq!((again.imported, again.updated), (0, 0));
        assert_eq!(again.skipped, first.imported);
        assert_eq!(db.count_songs().unwrap() as usize, first.imported);

        // Every song searchable by its own title, typed without diacritics.
        for song in db.list_songs().unwrap().iter().take(20) {
            let q = crate::videopsalm::fold_for_search(&song.title);
            let hits = db.search_songs(&q, 50).unwrap();
            assert!(hits.iter().any(|h| h.song_id == song.id), "title search failed for song id {}", song.id);
        }
    }
}
