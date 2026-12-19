use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json;

use crate::error::{Result, SongsError};
use crate::models::{SearchSongRow, Song, SongArrangementEntry, SongSection, SongWithSections};
use crate::videopsalm::fold_for_search;

pub struct SongsDb {
    pub(crate) conn: Mutex<Connection>,
    /// File this database was opened from (used to place backups beside it).
    path: Option<std::path::PathBuf>,
}

impl std::fmt::Debug for SongsDb {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SongsDb").finish_non_exhaustive()
    }
}

fn immutable_uri(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");

    let mut encoded = String::with_capacity(raw.len() + 8);
    for ch in raw.chars() {
        match ch {
            '%' => encoded.push_str("%25"),
            '?' => encoded.push_str("%3f"),
            '#' => encoded.push_str("%23"),
            ' ' => encoded.push_str("%20"),
            c => encoded.push(c),
        }
    }

    let is_windows_drive = {
        let bytes = encoded.as_bytes();
        bytes.len() >= 2 && bytes[1] == b':'
    };

    if encoded.starts_with('/') {
        format!("file://{encoded}?immutable=1")
    } else if is_windows_drive {
        format!("file:///{encoded}?immutable=1")
    } else {
        format!("file:{encoded}?immutable=1")
    }
}

impl SongsDb {
    /// Open the songs database. Tries read-write first (for user songs);
    /// falls back to immutable read-only if the database is on a read-only filesystem.
    pub fn open(path: &Path) -> Result<Self> {
        let conn = match Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) {
            Ok(c) => c,
            Err(_) => Connection::open_with_flags(
                immutable_uri(path),
                OpenFlags::SQLITE_OPEN_READ_ONLY
                    | OpenFlags::SQLITE_OPEN_URI
                    | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?,
        };
        let _ = conn.execute_batch("PRAGMA foreign_keys = ON");
        let db = Self {
            conn: Mutex::new(conn),
            path: Some(path.to_path_buf()),
        };
        db.migrate_schema()?;
        Ok(db)
    }

    /// Open a database for writing. Only tooling that builds or fixtures a
    /// database needs this; the shipped database is read-only at runtime.
    pub fn open_writable(path: &Path) -> Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA foreign_keys = ON")?;
        let db = Self { conn: Mutex::new(conn), path: Some(path.to_path_buf()) };
        db.migrate_schema()?;
        Ok(db)
    }

    /// Open the user's own writable songs database, creating it on first run and
    /// seeding it once with the songs from the bundled (read-only) database.
    pub fn open_user_db(user_path: &Path, seed_path: Option<&Path>) -> Result<Self> {
        if user_path.exists() {
            return Self::open_writable(user_path);
        }
        if let Some(parent) = user_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        // Build beside the final name and rename when complete, so an interrupted
        // first run never leaves a half-seeded database that would be trusted next time.
        let building = user_path.with_extension("db.building");
        let _ = std::fs::remove_file(&building);
        {
            let db = Self::open_writable(&building)?;
            db.init_schema()?;
            if let Some(seed) = seed_path.filter(|p| p.exists()) {
                db.seed_from_legacy(seed)?;
            }
        }
        std::fs::rename(&building, user_path)?;
        Self::open_writable(user_path)
    }

    /// Copy songs from a database that may predate the import columns (legacy
    /// columns only), keeping ids so sections stay attached. Never writes to `seed`.
    fn seed_from_legacy(&self, seed: &Path) -> Result<()> {
        {
            let conn = self.conn.lock().unwrap();
            let uri = immutable_uri(seed);
            conn.execute("ATTACH DATABASE ?1 AS seed", [&uri])?;
            let result = (|| -> Result<()> {
                let has_songs: bool = conn
                    .query_row("SELECT 1 FROM seed.sqlite_master WHERE type='table' AND name='songs'", [], |_| Ok(true))
                    .optional()?
                    .unwrap_or(false);
                let has_sections: bool = conn
                    .query_row("SELECT 1 FROM seed.sqlite_master WHERE type='table' AND name='song_sections'", [], |_| Ok(true))
                    .optional()?
                    .unwrap_or(false);
                if has_songs && has_sections {
                    conn.execute_batch(
                        "INSERT INTO main.songs (id, title, author, composer, copyright, ccli_number, themes)
                         SELECT id, title, author, composer, copyright, ccli_number, themes FROM seed.songs;
                         INSERT INTO main.song_sections (id, song_id, section_type, section_number, lyrics, order_index)
                         SELECT id, song_id, section_type, section_number, lyrics, order_index FROM seed.song_sections;",
                    )?;
                }
                Ok(())
            })();
            let _ = conn.execute("DETACH DATABASE seed", []);
            result?;
        }
        // Fill folds, play order and the search index for the copied rows.
        self.migrate_schema()
    }

    /// Initialize the database schema (for writable databases).
    pub fn init_schema(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(include_str!("../../../../data/schema.sql"))?;
        drop(conn);
        self.migrate_schema()?;
        Ok(())
    }

    fn table_columns(conn: &Connection, table: &str) -> Result<std::collections::HashSet<String>> {
        let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
        let mut out = std::collections::HashSet::new();
        for row in rows {
            out.insert(row?);
        }
        Ok(out)
    }

    fn has_table(conn: &Connection, table: &str) -> Result<bool> {
        let exists = conn
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?1 LIMIT 1",
                [table],
                |row| row.get::<_, i64>(0),
            )
            .optional()?;
        Ok(exists.is_some())
    }

    fn migrate_schema(&self) -> Result<()> {
        let mut conn = self.conn.lock().unwrap();
        if conn.is_readonly(rusqlite::DatabaseName::Main)? {
            return Ok(());
        }
        let tx = conn.transaction()?;

        if Self::has_table(&tx, "songs")? {
            let cols = Self::table_columns(&tx, "songs")?;
            if !cols.contains("source") {
                tx.execute("ALTER TABLE songs ADD COLUMN source TEXT", [])?;
            }
            if !cols.contains("source_id") {
                tx.execute("ALTER TABLE songs ADD COLUMN source_id TEXT", [])?;
            }
            if !cols.contains("source_hash") {
                tx.execute("ALTER TABLE songs ADD COLUMN source_hash TEXT", [])?;
            }
            if !cols.contains("title_fold") {
                tx.execute("ALTER TABLE songs ADD COLUMN title_fold TEXT NOT NULL DEFAULT ''", [])?;
            }
            if !cols.contains("imported_at") {
                tx.execute("ALTER TABLE songs ADD COLUMN imported_at TEXT", [])?;
            }
            if !cols.contains("updated_at") {
                tx.execute("ALTER TABLE songs ADD COLUMN updated_at TEXT NOT NULL DEFAULT (datetime('now'))", [])?;
            }
        }

        if Self::has_table(&tx, "song_sections")? {
            let cols = Self::table_columns(&tx, "song_sections")?;
            if !cols.contains("lyrics_fold") {
                tx.execute("ALTER TABLE song_sections ADD COLUMN lyrics_fold TEXT NOT NULL DEFAULT ''", [])?;
            }
        }

        if Self::has_table(&tx, "songs")? && Self::has_table(&tx, "song_sections")? {
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS song_arrangement (
                    id         INTEGER PRIMARY KEY AUTOINCREMENT,
                    song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
                    section_id INTEGER NOT NULL REFERENCES song_sections(id) ON DELETE CASCADE,
                    position   INTEGER NOT NULL,
                    UNIQUE(song_id, position)
                );
                DROP INDEX IF EXISTS idx_songs_source;
                CREATE UNIQUE INDEX IF NOT EXISTS idx_songs_source ON songs(source, source_id) WHERE source IS NOT NULL AND source_id IS NOT NULL;
                CREATE INDEX IF NOT EXISTS idx_song_arrangement_song ON song_arrangement(song_id, position);",
            )?;
        }

        // Backfill folds.
        let mut folds_changed = false;
        if Self::has_table(&tx, "songs")? {
            let mut stmt = tx.prepare("SELECT id, title, COALESCE(title_fold, '') FROM songs")?;
            let rows = stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)))?;
            let rows: Vec<(i64, String, String)> = rows.map(|r| r.map_err(SongsError::Database)).collect::<Result<Vec<_>>>()?;
            drop(stmt);
            for (id, title, existing) in rows {
                let folded = fold_for_search(&title);
                if existing != folded {
                    folds_changed = true;
                    tx.execute("UPDATE songs SET title_fold = ?1 WHERE id = ?2", params![folded, id])?;
                }
            }
        }
        if Self::has_table(&tx, "song_sections")? {
            let mut stmt = tx.prepare("SELECT id, lyrics, COALESCE(lyrics_fold, '') FROM song_sections")?;
            let rows = stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)))?;
            let rows: Vec<(i64, String, String)> = rows.map(|r| r.map_err(SongsError::Database)).collect::<Result<Vec<_>>>()?;
            drop(stmt);
            for (id, lyrics, existing) in rows {
                let folded = fold_for_search(&lyrics);
                if existing != folded {
                    folds_changed = true;
                    tx.execute("UPDATE song_sections SET lyrics_fold = ?1 WHERE id = ?2", params![folded, id])?;
                }
            }
        }

        // Songs that predate arrangements play their sections in order_index order.
        if Self::has_table(&tx, "songs")? && Self::has_table(&tx, "song_sections")? {
            tx.execute(
                "INSERT INTO song_arrangement (song_id, section_id, position)
                 SELECT ss.song_id, ss.id,
                        ROW_NUMBER() OVER (PARTITION BY ss.song_id ORDER BY ss.order_index, ss.id) - 1
                 FROM song_sections ss
                 WHERE ss.song_id NOT IN (SELECT DISTINCT song_id FROM song_arrangement)",
                [],
            )?;
        }

        if folds_changed || !Self::fts_is_current(&tx)? {
            Self::rebuild_fts(&tx)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// True when the FTS table exists with the folded columns.
    fn fts_is_current(conn: &Connection) -> Result<bool> {
        if !Self::has_table(conn, "song_sections_fts")? {
            return Ok(false);
        }
        let cols = Self::table_columns(conn, "song_sections_fts")?;
        Ok(cols.contains("title_fold") && cols.contains("lyrics_fold") && cols.contains("section_id"))
    }

    fn rebuild_fts(conn: &Connection) -> Result<()> {
        if !Self::has_table(conn, "songs")? || !Self::has_table(conn, "song_sections")? {
            return Ok(());
        }
        // Drop old external-content triggers/tables if present.
        conn.execute_batch(
            "DROP TRIGGER IF EXISTS song_sections_ai;
             DROP TRIGGER IF EXISTS song_sections_ad;
             DROP TRIGGER IF EXISTS song_sections_au;
             DROP TABLE IF EXISTS song_sections_fts;
             CREATE VIRTUAL TABLE song_sections_fts USING fts5(
                 song_id UNINDEXED,
                 section_id UNINDEXED,
                 title,
                 lyrics,
                 title_fold,
                 lyrics_fold,
                 tokenize='unicode61'
             );
             INSERT INTO song_sections_fts(rowid, song_id, section_id, title, lyrics, title_fold, lyrics_fold)
             SELECT ss.id, ss.song_id, ss.id, so.title, ss.lyrics, COALESCE(so.title_fold, ''), COALESCE(ss.lyrics_fold, '')
             FROM song_sections ss JOIN songs so ON so.id = ss.song_id;",
        )?;
        Ok(())
    }

    /// Re-index one song's sections (rowid of each FTS row is the section id).
    pub(crate) fn refresh_song_fts(conn: &Connection, song_id: i64) -> Result<()> {
        conn.execute("DELETE FROM song_sections_fts WHERE song_id = ?1", [song_id])?;
        conn.execute(
            "INSERT INTO song_sections_fts(rowid, song_id, section_id, title, lyrics, title_fold, lyrics_fold)
             SELECT ss.id, ss.song_id, ss.id, so.title, ss.lyrics, COALESCE(so.title_fold, ''), COALESCE(ss.lyrics_fold, '')
             FROM song_sections ss JOIN songs so ON so.id = ss.song_id
             WHERE ss.song_id = ?1",
            [song_id],
        )?;
        Ok(())
    }

    pub(crate) fn normalize_song(mut song: Song) -> Song {
        song.title_fold = fold_for_search(&song.title);
        song
    }

    pub(crate) fn normalize_section(mut section: SongSection) -> SongSection {
        section.lyrics_fold = fold_for_search(&section.lyrics);
        section
    }

    pub fn insert_song(&self, song: &Song) -> Result<i64> {
        let song = Self::normalize_song(song.clone());
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO songs (title, author, composer, copyright, ccli_number, themes, source, source_id, source_hash, title_fold, imported_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, COALESCE(?12, datetime('now')))",
            params![
                song.title,
                song.author,
                song.composer,
                song.copyright,
                song.ccli_number,
                serde_json::to_string(&song.themes)?,
                song.source,
                song.source_id,
                song.source_hash,
                song.title_fold,
                song.imported_at,
                if song.updated_at.is_empty() { None } else { Some(song.updated_at.clone()) },
            ],
        )?;
        let id = conn.last_insert_rowid();
        Self::refresh_song_fts(&conn, id)?;
        Ok(id)
    }

    pub fn insert_section(&self, section: &SongSection) -> Result<i64> {
        let section = Self::normalize_section(section.clone());
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO song_sections (song_id, section_type, section_number, lyrics, order_index, lyrics_fold)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                section.song_id,
                section.section_type.as_str(),
                section.section_number,
                section.lyrics,
                section.order_index,
                section.lyrics_fold,
            ],
        )?;
        let id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO song_arrangement (song_id, section_id, position)
             VALUES (?1, ?2, (SELECT COALESCE(MAX(position) + 1, 0) FROM song_arrangement WHERE song_id = ?1))",
            params![section.song_id, id],
        )?;
        Self::refresh_song_fts(&conn, section.song_id)?;
        Ok(id)
    }

    pub fn create_song(&self, song: &Song, sections: &[SongSection]) -> Result<SongWithSections> {
        let song = Self::normalize_song(song.clone());
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO songs (title, author, composer, copyright, ccli_number, themes, source, source_id, source_hash, title_fold, imported_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, COALESCE(?12, datetime('now')))",
            params![
                song.title,
                song.author,
                song.composer,
                song.copyright,
                song.ccli_number,
                serde_json::to_string(&song.themes)?,
                song.source,
                song.source_id,
                song.source_hash,
                song.title_fold,
                song.imported_at,
                if song.updated_at.is_empty() { None } else { Some(song.updated_at.clone()) },
            ],
        )?;
        let song_id = tx.last_insert_rowid();
        let mut inserted_sections: Vec<SongSection> = Vec::new();
        for s in sections {
            let mut s = Self::normalize_section(s.clone());
            s.song_id = song_id;
            tx.execute(
                "INSERT INTO song_sections (song_id, section_type, section_number, lyrics, order_index, lyrics_fold)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![s.song_id, s.section_type.as_str(), s.section_number, s.lyrics, s.order_index, s.lyrics_fold],
            )?;
            s.id = tx.last_insert_rowid();
            inserted_sections.push(s);
        }
        for (pos, s) in inserted_sections.iter().enumerate() {
            tx.execute(
                "INSERT INTO song_arrangement (song_id, section_id, position) VALUES (?1, ?2, ?3)",
                params![song_id, s.id, pos as i32],
            )?;
        }
        Self::refresh_song_fts(&tx, song_id)?;
        tx.commit()?;
        drop(conn);
        self.get_song(song_id)?.ok_or_else(|| SongsError::NotFound(song_id.to_string()))
    }

    pub(crate) fn get_song_row(conn: &Connection, song_id: i64) -> Result<Option<Song>> {
        conn.query_row(
            "SELECT id, title, author, composer, copyright, ccli_number, themes, source, source_id, source_hash, COALESCE(title_fold,''), imported_at, updated_at
             FROM songs WHERE id = ?1",
            [song_id],
            |row| {
                let themes_json: String = row.get::<_, Option<String>>(6)?.unwrap_or_else(|| "[]".to_string());
                let themes: Vec<String> = serde_json::from_str(&themes_json).unwrap_or_default();
                Ok(Song {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    author: row.get(2)?,
                    composer: row.get(3)?,
                    copyright: row.get(4)?,
                    ccli_number: row.get(5)?,
                    themes,
                    source: row.get(7)?,
                    source_id: row.get(8)?,
                    source_hash: row.get(9)?,
                    title_fold: row.get(10)?,
                    imported_at: row.get(11)?,
                    updated_at: row.get(12)?,
                })
            },
        )
        .optional()
        .map_err(SongsError::Database)
    }

    pub(crate) fn get_sections_for_song(conn: &Connection, song_id: i64) -> Result<Vec<SongSection>> {
        let mut stmt = conn.prepare(
            "SELECT id, song_id, section_type, section_number, lyrics, order_index, COALESCE(lyrics_fold,'')
             FROM song_sections WHERE song_id = ?1 ORDER BY order_index, id",
        )?;
        let rows = stmt.query_map([song_id], |row| {
            let section_type_str: String = row.get(2)?;
            Ok(SongSection {
                id: row.get(0)?,
                song_id: row.get(1)?,
                section_type: crate::models::SectionType::from_str(&section_type_str),
                section_number: row.get(3)?,
                lyrics: row.get(4)?,
                order_index: row.get(5)?,
                lyrics_fold: row.get(6)?,
            })
        })?;
        rows.map(|r| r.map_err(SongsError::Database)).collect()
    }

    pub(crate) fn get_arrangement_for_song(conn: &Connection, song_id: i64) -> Result<Vec<SongArrangementEntry>> {
        let mut stmt = conn.prepare(
            "SELECT id, song_id, section_id, position FROM song_arrangement WHERE song_id = ?1 ORDER BY position, id",
        )?;
        let rows = stmt.query_map([song_id], |row| {
            Ok(SongArrangementEntry {
                id: row.get(0)?,
                song_id: row.get(1)?,
                section_id: row.get(2)?,
                position: row.get(3)?,
            })
        })?;
        rows.map(|r| r.map_err(SongsError::Database)).collect()
    }

    /// Copy the whole database to `dest` (a consistent snapshot, safe while open).
    pub fn backup_to(&self, dest: &Path) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let dest_str = dest
            .to_str()
            .ok_or_else(|| SongsError::InvalidInput("Backup path is not valid text".to_string()))?;
        if dest.exists() {
            return Err(SongsError::InvalidInput(format!("Backup file already exists: {dest_str}")));
        }
        conn.execute("VACUUM INTO ?1", [dest_str])?;
        Ok(())
    }

    /// Snapshot the database next to itself as `<name>.bak-YYYYMMDD-HHMMSS.db`.
    /// Returns the backup's path. Never overwrites an earlier backup.
    pub fn backup_beside(&self) -> Result<std::path::PathBuf> {
        let path = self
            .path
            .clone()
            .ok_or_else(|| SongsError::InvalidInput("This songs database has no file to back up".to_string()))?;
        let stamp: String = {
            let conn = self.conn.lock().unwrap();
            conn.query_row("SELECT strftime('%Y%m%d-%H%M%S', 'now', 'localtime')", [], |r| r.get(0))?
        };
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("songs");
        let dir = path.parent().unwrap_or_else(|| Path::new("."));
        let mut dest = dir.join(format!("{stem}.bak-{stamp}.db"));
        let mut n = 1;
        while dest.exists() {
            dest = dir.join(format!("{stem}.bak-{stamp}-{n}.db"));
            n += 1;
        }
        self.backup_to(&dest)?;
        Ok(dest)
    }

    /// A value that changes whenever the song library changes (add, edit, delete,
    /// import). Cheap to read; used to know when the detection index is stale.
    pub fn library_stamp(&self) -> Result<String> {
        let conn = self.conn.lock().unwrap();
        // `total_changes` counts every row this connection has written, so any
        // add/edit/delete/import moves it immediately (even within one second).
        // The song count covers a different connection having changed the file.
        let songs: i64 = conn.query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0))?;
        Ok(format!("{}:{songs}", conn.total_changes()))
    }

    pub fn get_song(&self, song_id: i64) -> Result<Option<SongWithSections>> {
        let conn = self.conn.lock().unwrap();
        let Some(song) = Self::get_song_row(&conn, song_id)? else { return Ok(None); };
        let sections = Self::get_sections_for_song(&conn, song_id)?;
        let arrangement = Self::get_arrangement_for_song(&conn, song_id)?;
        Ok(Some(SongWithSections { song, sections, arrangement }))
    }

    pub fn list_songs(&self) -> Result<Vec<Song>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, title, author, composer, copyright, ccli_number, themes, source, source_id, source_hash, COALESCE(title_fold,''), imported_at, updated_at
             FROM songs ORDER BY title COLLATE NOCASE",
        )?;
        let rows = stmt.query_map([], |row| {
            let themes_json: String = row.get::<_, Option<String>>(6)?.unwrap_or_else(|| "[]".to_string());
            let themes: Vec<String> = serde_json::from_str(&themes_json).unwrap_or_default();
            Ok(Song {
                id: row.get(0)?,
                title: row.get(1)?,
                author: row.get(2)?,
                composer: row.get(3)?,
                copyright: row.get(4)?,
                ccli_number: row.get(5)?,
                themes,
                source: row.get(7)?,
                source_id: row.get(8)?,
                source_hash: row.get(9)?,
                title_fold: row.get(10)?,
                imported_at: row.get(11)?,
                updated_at: row.get(12)?,
            })
        })?;
        rows.map(|r| r.map_err(SongsError::Database)).collect()
    }

    pub fn update_song(&self, song: &Song, sections: &[SongSection]) -> Result<SongWithSections> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let existing = Self::get_song_row(&tx, song.id)?.ok_or_else(|| SongsError::NotFound(song.id.to_string()))?;
        let old_sections = Self::get_sections_for_song(&tx, song.id)?;
        let old_arrangement = Self::get_arrangement_for_song(&tx, song.id)?;

        let mut merged = song.clone();
        // Preserve source metadata by default; import path can pass explicit new values later.
        if merged.source.is_none() { merged.source = existing.source.clone(); }
        if merged.source_id.is_none() { merged.source_id = existing.source_id.clone(); }
        if merged.source_hash.is_none() { merged.source_hash = existing.source_hash.clone(); }
        if merged.imported_at.is_none() { merged.imported_at = existing.imported_at.clone(); }
        merged.title_fold = fold_for_search(&merged.title);

        tx.execute(
            "UPDATE songs SET title=?1, author=?2, composer=?3, copyright=?4, ccli_number=?5, themes=?6, source=?7, source_id=?8, source_hash=?9, title_fold=?10, imported_at=?11, updated_at=datetime('now')
             WHERE id=?12",
            params![
                merged.title,
                merged.author,
                merged.composer,
                merged.copyright,
                merged.ccli_number,
                serde_json::to_string(&merged.themes)?,
                merged.source,
                merged.source_id,
                merged.source_hash,
                merged.title_fold,
                merged.imported_at,
                song.id,
            ],
        )?;

        tx.execute("DELETE FROM song_arrangement WHERE song_id = ?1", [song.id])?;
        tx.execute("DELETE FROM song_sections WHERE song_id = ?1", [song.id])?;

        let mut inserted_sections: Vec<SongSection> = Vec::new();
        for s in sections {
            let mut s = Self::normalize_section(s.clone());
            s.song_id = song.id;
            tx.execute(
                "INSERT INTO song_sections (song_id, section_type, section_number, lyrics, order_index, lyrics_fold)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![s.song_id, s.section_type.as_str(), s.section_number, s.lyrics, s.order_index, s.lyrics_fold],
            )?;
            s.id = tx.last_insert_rowid();
            inserted_sections.push(s);
        }

        // Preserve arrangement when possible by mapping old section IDs by signature/position.
        let mut new_arrangement_positions: Vec<i64> = Vec::new();
        if !old_arrangement.is_empty() {
            for a in &old_arrangement {
                if let Some(old_sec) = old_sections.iter().find(|s| s.id == a.section_id) {
                    let mut matched = inserted_sections.iter().find(|s| {
                        s.section_type.as_str() == old_sec.section_type.as_str()
                            && s.section_number == old_sec.section_number
                            && s.lyrics == old_sec.lyrics
                    });
                    if matched.is_none() && (a.position as usize) < inserted_sections.len() {
                        matched = Some(&inserted_sections[a.position as usize]);
                    }
                    if let Some(m) = matched {
                        new_arrangement_positions.push(m.id);
                    }
                }
            }
        }
        if new_arrangement_positions.is_empty() {
            // default sequential
            new_arrangement_positions = inserted_sections.iter().map(|s| s.id).collect();
        } else {
            // ensure any newly added sections not referenced are appended
            for s in &inserted_sections {
                if !new_arrangement_positions.contains(&s.id) {
                    new_arrangement_positions.push(s.id);
                }
            }
        }
        for (pos, section_id) in new_arrangement_positions.iter().enumerate() {
            tx.execute(
                "INSERT INTO song_arrangement (song_id, section_id, position) VALUES (?1, ?2, ?3)",
                params![song.id, section_id, pos as i32],
            )?;
        }

        Self::refresh_song_fts(&tx, song.id)?;
        tx.commit()?;
        drop(conn);
        self.get_song(song.id)?.ok_or_else(|| SongsError::NotFound(song.id.to_string()))
    }

    pub fn update_section_lyrics(&self, section_id: i64, lyrics: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let song_id: i64 = conn.query_row("SELECT song_id FROM song_sections WHERE id = ?1", [section_id], |r| r.get(0))?;
        conn.execute(
            "UPDATE song_sections SET lyrics = ?1, lyrics_fold = ?2 WHERE id = ?3",
            params![lyrics, fold_for_search(lyrics), section_id],
        )?;
        conn.execute("UPDATE songs SET updated_at = datetime('now') WHERE id = ?1", [song_id])?;
        Self::refresh_song_fts(&conn, song_id)?;
        Ok(())
    }

    pub fn delete_song(&self, song_id: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM song_sections_fts WHERE song_id = ?1", [song_id])?;
        conn.execute("DELETE FROM songs WHERE id = ?1", [song_id])?;
        Ok(())
    }

    pub fn count_songs(&self) -> Result<i64> {
        let conn = self.conn.lock().unwrap();
        let count = conn.query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0))?;
        Ok(count)
    }

    pub fn get_random_song(&self) -> Result<Option<SongWithSections>> {
        let conn = self.conn.lock().unwrap();
        let id: Option<i64> = conn
            .query_row("SELECT id FROM songs ORDER BY RANDOM() LIMIT 1", [], |r| r.get(0))
            .optional()?;
        drop(conn);
        match id {
            Some(id) => self.get_song(id),
            None => Ok(None),
        }
    }

    pub fn search_songs(&self, query: &str, limit: usize) -> Result<Vec<SearchSongRow>> {
        let conn = self.conn.lock().unwrap();
        crate::search::search_songs(&conn, query, limit)
    }

    pub fn search_songs_by_title(&self, query: &str, limit: usize) -> Result<Vec<Song>> {
        let conn = self.conn.lock().unwrap();
        let q = format!("%{}%", query.trim());
        let mut stmt = conn.prepare(
            "SELECT id, title, author, composer, copyright, ccli_number, themes, source, source_id, source_hash, COALESCE(title_fold,''), imported_at, updated_at
             FROM songs
             WHERE title LIKE ?1 OR title_fold LIKE lower(?1)
             ORDER BY CASE WHEN title LIKE ?2 THEN 0 ELSE 1 END, title COLLATE NOCASE
             LIMIT ?3",
        )?;
        let prefix = format!("{}%", query.trim());
        let rows = stmt.query_map(params![q, prefix, limit as i64], |row| {
            let themes_json: String = row.get::<_, Option<String>>(6)?.unwrap_or_else(|| "[]".to_string());
            let themes: Vec<String> = serde_json::from_str(&themes_json).unwrap_or_default();
            Ok(Song {
                id: row.get(0)?,
                title: row.get(1)?,
                author: row.get(2)?,
                composer: row.get(3)?,
                copyright: row.get(4)?,
                ccli_number: row.get(5)?,
                themes,
                source: row.get(7)?,
                source_id: row.get(8)?,
                source_hash: row.get(9)?,
                title_fold: row.get(10)?,
                imported_at: row.get(11)?,
                updated_at: row.get(12)?,
            })
        })?;
        rows.map(|r| r.map_err(SongsError::Database)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::SectionType;

    fn tmp(tag: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("rhema-dbtest-{}-{}-{:?}.db", tag, std::process::id(), std::thread::current().id()));
        let _ = std::fs::remove_file(&p);
        p
    }

    /// The songs tables exactly as shipped before VideoPsalm import existed.
    const LEGACY_SCHEMA: &str = "
        CREATE TABLE songs (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, author TEXT, composer TEXT, copyright TEXT, ccli_number TEXT, themes TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE TABLE song_sections (id INTEGER PRIMARY KEY AUTOINCREMENT, song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
            section_type TEXT NOT NULL, section_number INTEGER NOT NULL, lyrics TEXT NOT NULL, order_index INTEGER NOT NULL, UNIQUE(song_id, section_type, section_number));
        CREATE VIRTUAL TABLE song_sections_fts USING fts5(lyrics, content='song_sections', content_rowid='id', tokenize='unicode61');
        CREATE TRIGGER song_sections_ai AFTER INSERT ON song_sections BEGIN INSERT INTO song_sections_fts(rowid, lyrics) VALUES (new.id, new.lyrics); END;
        INSERT INTO songs (id, title, themes) VALUES (1, 'Ọlọrun Ńlá', '[]');
        INSERT INTO song_sections (song_id, section_type, section_number, lyrics, order_index) VALUES (1, 'chorus', 1, 'second played', 2);
        INSERT INTO song_sections (song_id, section_type, section_number, lyrics, order_index) VALUES (1, 'verse', 1, 'first played', 1);
    ";

    #[test]
    fn migration_upgrades_legacy_database_in_place() {
        let path = tmp("legacy");
        {
            let c = Connection::open(&path).unwrap();
            c.execute_batch(LEGACY_SCHEMA).unwrap();
        }
        let db = SongsDb::open_writable(&path).unwrap();
        let song = db.get_song(1).unwrap().unwrap();
        // old songs keep their order: arrangement is backfilled from order_index
        let order: Vec<String> = song
            .arrangement
            .iter()
            .map(|a| song.sections.iter().find(|s| s.id == a.section_id).unwrap().lyrics.clone())
            .collect();
        assert_eq!(order, vec!["first played", "second played"]);
        assert_eq!(song.song.title_fold, "olorun nla");
        assert!(song.song.source.is_none());
        // folded search works on pre-existing songs
        let hits = db.search_songs("olorun", 5).unwrap();
        assert_eq!(hits.len(), 1);
        // and running it again changes nothing
        drop(db);
        let again = SongsDb::open_writable(&path).unwrap();
        assert_eq!(again.get_song(1).unwrap().unwrap().arrangement.len(), 2);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn update_song_preserves_source_metadata_and_arrangement() {
        let path = tmp("preserve");
        let db = SongsDb::open_writable(&path).unwrap();
        db.init_schema().unwrap();
        let song = Song {
            id: 0, title: "T".into(), author: None, composer: None, copyright: None, ccli_number: None, themes: vec![],
            source: Some("videopsalm".into()), source_id: Some("guid-1".into()), source_hash: Some("abc".into()),
            title_fold: String::new(), imported_at: Some("2026-12-19 10:00:00".into()), updated_at: String::new(),
        };
        let sec = |n: i32, t: SectionType, l: &str| SongSection { id: 0, song_id: 0, section_type: t, section_number: n, lyrics: l.into(), order_index: n, lyrics_fold: String::new() };
        let created = db.create_song(&song, &[sec(1, SectionType::Verse, "verse"), sec(2, SectionType::Chorus, "chorus")]).unwrap();

        // The editor sends back a Song with no source info, as the UI does.
        let mut edited = created.song.clone();
        edited.source = None; edited.source_id = None; edited.source_hash = None; edited.imported_at = None;
        edited.title = "T edited".into();
        let updated = db.update_song(&edited, &created.sections).unwrap();
        assert_eq!(updated.song.source.as_deref(), Some("videopsalm"));
        assert_eq!(updated.song.source_id.as_deref(), Some("guid-1"));
        assert_eq!(updated.song.source_hash.as_deref(), Some("abc"));
        assert_eq!(updated.arrangement.len(), 2);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn user_db_is_created_once_and_seeded_from_bundled_songs() {
        let seed_path = tmp("seed");
        {
            let seed = SongsDb::open_writable(&seed_path).unwrap();
            seed.init_schema().unwrap();
            let sec = SongSection { id: 0, song_id: 0, section_type: SectionType::Verse, section_number: 1, lyrics: "seed words".into(), order_index: 1, lyrics_fold: String::new() };
            let song = |t: &str| Song { id: 0, title: t.into(), author: None, composer: None, copyright: None, ccli_number: None, themes: vec![], source: None, source_id: None, source_hash: None, title_fold: String::new(), imported_at: None, updated_at: String::new() };
            seed.create_song(&song("Seed One"), &[sec.clone()]).unwrap();
            seed.create_song(&song("Seed Two"), &[sec]).unwrap();
        }
        let user_path = tmp("user");
        let first = SongsDb::open_user_db(&user_path, Some(&seed_path)).unwrap();
        assert_eq!(first.count_songs().unwrap(), 2);
        let id = first.list_songs().unwrap()[0].id;
        first.delete_song(id).unwrap();
        drop(first);
        // Re-opening must neither re-seed nor lose the user's change.
        let second = SongsDb::open_user_db(&user_path, Some(&seed_path)).unwrap();
        assert_eq!(second.count_songs().unwrap(), 1);
        assert_eq!(second.search_songs("seed words", 5).unwrap().len(), 1);
        std::fs::remove_file(seed_path).unwrap();
        std::fs::remove_file(user_path).unwrap();
    }

    #[test]
    fn user_db_seeds_from_legacy_bundled_database_without_touching_it() {
        let seed_path = tmp("legacyseed");
        {
            let c = Connection::open(&seed_path).unwrap();
            c.execute_batch(LEGACY_SCHEMA).unwrap();
        }
        let before = std::fs::metadata(&seed_path).unwrap().len();
        let user_path = tmp("legacyuser");
        let db = SongsDb::open_user_db(&user_path, Some(&seed_path)).unwrap();
        let song = db.get_song(1).unwrap().unwrap();
        assert_eq!(song.sections.len(), 2);
        assert_eq!(song.arrangement.len(), 2);
        assert_eq!(db.search_songs("olorun", 5).unwrap().len(), 1);
        assert_eq!(std::fs::metadata(&seed_path).unwrap().len(), before, "bundled db must stay untouched");
        std::fs::remove_file(seed_path).unwrap();
        std::fs::remove_file(user_path).unwrap();
    }

    #[test]
    fn backup_beside_writes_timestamped_copy_and_never_overwrites() {
        let path = tmp("beside");
        let db = SongsDb::open_writable(&path).unwrap();
        db.init_schema().unwrap();
        let a = db.backup_beside().unwrap();
        let b = db.backup_beside().unwrap();
        assert_ne!(a, b);
        assert_eq!(a.parent(), path.parent());
        assert!(a.file_name().unwrap().to_string_lossy().contains(".bak-"));
        for f in [a, b, path] { std::fs::remove_file(f).unwrap(); }
    }

    #[test]
    fn stamp_is_stable_when_nothing_changes() {
        let path = tmp("stampstable");
        let db = SongsDb::open_writable(&path).unwrap();
        db.init_schema().unwrap();
        assert_eq!(db.library_stamp().unwrap(), db.library_stamp().unwrap());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn stamp_changes_on_create_update_section_delete_and_import() {
        use crate::import::tests_support::one_song_source;
        let path = tmp("stamp");
        let db = SongsDb::open_writable(&path).unwrap();
        db.init_schema().unwrap();
        let mut seen = vec![db.library_stamp().unwrap()];
        let mut expect_new = |db: &SongsDb, what: &str| {
            let s = db.library_stamp().unwrap();
            assert!(!seen.contains(&s), "stamp did not change after {what}");
            seen.push(s);
        };

        let song = Song { id: 0, title: "T".into(), author: None, composer: None, copyright: None, ccli_number: None, themes: vec![], source: None, source_id: None, source_hash: None, title_fold: String::new(), imported_at: None, updated_at: String::new() };
        let sec = SongSection { id: 0, song_id: 0, section_type: SectionType::Verse, section_number: 1, lyrics: "one two".into(), order_index: 1, lyrics_fold: String::new() };
        let created = db.create_song(&song, &[sec]).unwrap();
        expect_new(&db, "create_song");

        // two edits in the same second must still differ
        db.update_section_lyrics(created.sections[0].id, "one three").unwrap();
        expect_new(&db, "update_section_lyrics");
        db.update_section_lyrics(created.sections[0].id, "one four").unwrap();
        expect_new(&db, "second update_section_lyrics");

        let mut edited = created.song.clone();
        edited.title = "T2".into();
        db.update_song(&edited, &created.sections).unwrap();
        expect_new(&db, "update_song");

        db.apply_videopsalm_import(&one_song_source(), &crate::models::ImportDecisions { confirm_apply: false }, &mut |_, _| {}).unwrap();
        expect_new(&db, "import");

        db.delete_song(created.song.id).unwrap();
        expect_new(&db, "delete_song");
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn source_key_is_unique_but_manual_songs_are_not_constrained() {
        let path = tmp("unique");
        let db = SongsDb::open_writable(&path).unwrap();
        db.init_schema().unwrap();
        let mut s = Song { id: 0, title: "A".into(), author: None, composer: None, copyright: None, ccli_number: None, themes: vec![], source: Some("videopsalm".into()), source_id: Some("g".into()), source_hash: None, title_fold: String::new(), imported_at: None, updated_at: String::new() };
        db.insert_song(&s).unwrap();
        assert!(db.insert_song(&s).is_err(), "same (source, source_id) twice must fail");
        s.source = None; s.source_id = None;
        db.insert_song(&s).unwrap();
        db.insert_song(&s).unwrap();
        std::fs::remove_file(path).unwrap();
    }
}
