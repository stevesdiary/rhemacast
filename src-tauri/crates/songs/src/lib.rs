pub mod db;
pub mod error;
pub mod import;
pub mod models;
pub mod search;
pub mod song_match;
pub mod song_track;
pub mod videopsalm;

pub use db::SongsDb;
pub use error::{Result, SongsError};
pub use models::{ImportDecisions, ImportIssue, ImportPreview, ImportPreviewItem, ImportReport, SearchSongRow, SectionType, Song, SongSection, SongWithSections};
pub use search::search_songs;
pub use song_match::{CandidateScore, SongIndex, TranscriptWindow};
pub use song_track::{accept_threshold, SongHit, SongTracker, MIN_CONFIDENCE};
pub use videopsalm::{load_videopsalm_source, LoadedSource, MappedSong, MappedSection, SongImportIssue};