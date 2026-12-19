/** A song the backend suggests from the live transcript (event `song_detections`). */
export interface SongDetectionPayload {
  song_id: number
  title: string
  author: string | null
  confidence: number
  /** "direct" = confident match, "semantic" = looser match. */
  source: "direct" | "semantic"
  matched_line: string
  section_label: string
  transcript_snippet: string
  /** True when the voice sounded sung while this matched. */
  sounded_sung: boolean
}

/** A suggestion as held in the store, stamped when it last arrived. */
export interface SongDetection extends SongDetectionPayload {
  received_at: number
}
