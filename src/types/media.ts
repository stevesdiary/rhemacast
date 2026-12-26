export type MediaKind = "video" | "audio" | "image"

/** fit: whole picture, black bars. fill: cover, cropped. stretch: cover, distorted. */
export type FitMode = "fit" | "fill" | "stretch"

/** A picked file. Only the path is kept; the file is read from disk when shown. */
export interface MediaItem {
  id: string
  path: string
  name: string
  kind: MediaKind
  fit: FitMode
}

/** What an output window needs to show one media item. */
export interface MediaPayload {
  id: string
  name: string
  /** Asset-protocol URL of the file. */
  url: string
  kind: MediaKind
  fit: FitMode
  loop: boolean
  /** 0 to 1. */
  volume: number
  /** Start paused: an output is rejoining something that was paused. */
  paused: boolean
  /** Seconds to start from; non-zero when an output joins mid-playback. */
  startAt: number
  /** Changes on every presentation, so presenting the same file restarts it. */
  startToken: number
}

export type MediaCommand =
  | { type: "play" }
  | { type: "pause" }
  | { type: "seek"; time: number }

/** Reported by the Main output, the one that plays the sound. */
export interface MediaStatus {
  id: string
  startToken: number
  playing: boolean
  /** Played to the end without looping. */
  ended: boolean
  time: number
  duration: number
  error: string | null
}
