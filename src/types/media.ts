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
  /** Seconds to start from; non-zero when an output joins mid-playback. */
  startAt: number
  /** Changes on every presentation, so presenting the same file restarts it. */
  startToken: number
}
