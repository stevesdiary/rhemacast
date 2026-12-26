import type { MediaKind } from "@/types"

/** Mirrored by `ALLOWED` in `src-tauri/src/commands/media.rs`. */
export const MEDIA_EXTENSIONS: Record<MediaKind, string[]> = {
  video: ["mp4", "mov"],
  audio: ["mp3", "m4a", "wav"],
  image: ["jpg", "jpeg", "png", "gif", "webp"],
}

export function mediaKindFromPath(path: string): MediaKind | null {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase()
  if (!ext) return null
  const kinds = Object.keys(MEDIA_EXTENSIONS) as MediaKind[]
  return kinds.find((kind) => MEDIA_EXTENSIONS[kind].includes(ext)) ?? null
}
