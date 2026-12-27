export type SectionType =
  | "verse"
  | "chorus"
  | "bridge"
  | "pre_chorus"
  | "tag"
  | "intro"
  | "outro"
  | string // Allow custom section types

export interface Song {
  id: number
  title: string
  author: string | null
  composer: string | null
  copyright: string | null
  ccli_number: string | null
  themes: string[]
  /** Where the song came from, e.g. "videopsalm". Absent for songs typed in Rhema. */
  source?: string | null
  source_id?: string | null
  source_hash?: string | null
  title_fold?: string
  imported_at?: string | null
  updated_at?: string
}

export interface SongSection {
  id: number
  song_id: number
  section_type: SectionType
  section_number: number
  lyrics: string
  order_index: number
  lyrics_fold?: string
}

/** One step of play order. A section can appear more than once (repeated chorus). */
export interface SongArrangementEntry {
  id: number
  song_id: number
  section_id: number
  position: number
}

export interface SongWithSections {
  song: Song
  sections: SongSection[]
  /** Play order. Missing or empty means: use `order_index`. */
  arrangement?: SongArrangementEntry[]
}

export type ImportStatus = "new" | "changed" | "unchanged" | "edited_in_rhema"

export interface ImportIssue {
  sourceName: string
  sourceId: string | null
  message: string
}

export interface ImportPreviewItem {
  sourceId: string | null
  title: string
  status: ImportStatus
  /** New, but Rhema already has a song with exactly this title. */
  titleMatch?: boolean
}

export interface ImportPreview {
  total: number
  newCount: number
  changedCount: number
  unchangedCount: number
  editedInRhemaCount: number
  failedCount: number
  items: ImportPreviewItem[]
  issues: ImportIssue[]
  sampleTitles: string[]
}

export type ImportChoice = "keep_both" | "replace"

export interface ImportDecisions {
  choices?: Record<string, ImportChoice>
  confirmApply: boolean
}

export interface ImportReport {
  backupPath: string | null
  total: number
  imported: number
  updated: number
  skipped: number
  failed: number
  issues: ImportIssue[]
  possibleDuplicates: string[]
}

export interface SearchSongRow {
  song_id: number
  title: string
  author: string | null
  section_type: string
  section_number: number
  lyrics: string
  rank: number
  phrase_match: boolean
}
