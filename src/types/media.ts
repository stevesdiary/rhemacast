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
