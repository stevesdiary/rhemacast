import { convertFileSrc } from "@tauri-apps/api/core"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import type { MediaItem, MediaPayload } from "@/types"

let token = 0

/** Where the preview has got to in the file it shows. */
interface Cue {
  id: string
  time: number
  playing: boolean
}

let cue: Cue | null = null
let inPreview: MediaItem | null = null

export function reportPreview(id: string, time: number, playing: boolean): void {
  if (inPreview?.id === id) cue = { id, time, playing }
}

/** The file showing in the preview, if any. */
export function previewedItem(): MediaItem | null {
  const shown = useBroadcastStore.getState().previewMedia
  return shown && inPreview?.id === shown.id ? inPreview : null
}

function toPayload(item: MediaItem, from?: Cue | null): MediaPayload {
  // Time-based, so a reloaded window never reuses a token an output still holds.
  token = Math.max(Date.now(), token + 1)
  return {
    id: item.id,
    name: item.name,
    url: convertFileSrc(item.path),
    kind: item.kind,
    fit: item.fit,
    loop: false,
    volume: useBroadcastStore.getState().liveMedia?.volume ?? 1,
    paused: from ? !from.playing : false,
    startAt: from?.time ?? 0,
    startToken: token,
  }
}

/** Put a media item on the live output, turning Go live on. */
export function presentMedia(
  item: MediaItem,
  { preview = true }: { preview?: boolean } = {}
): void {
  const store = useBroadcastStore.getState()
  // A video in the preview goes on air exactly as the preview has it.
  const cued =
    item.kind === "video" && previewedItem()?.id === item.id && cue?.id === item.id
  const payload = toPayload(item, cued ? cue : null)
  if (preview) {
    inPreview = item
    store.setPreviewMedia(payload)
  }
  store.setLiveMedia(payload, { goLive: true })
}

let latestRequest = 0

/**
 * The operator's "Go live": checks the file and the output first, and gives up
 * if anything else was put on air while it was checking.
 */
export async function goLiveWithMedia(
  item: MediaItem,
  outputOnAir: () => Promise<boolean>
): Promise<"live" | "missing" | "no-output" | "superseded"> {
  const request = ++latestRequest
  const revision = useBroadcastStore.getState().liveRevision
  const stale = () =>
    request !== latestRequest ||
    revision !== useBroadcastStore.getState().liveRevision

  const found = await useMediaStore.getState().checkPath(item.path)
  if (stale()) return "superseded"
  if (!found) return "missing"
  // Only sound needs the Main output; a picture can go anywhere.
  if (item.kind !== "image" && !(await outputOnAir())) return "no-output"
  if (stale()) return "superseded"
  presentMedia(item)
  return "live"
}

/** Show a media item in the program preview without making it live. */
export function previewMedia(item: MediaItem): void {
  if (previewedItem()?.id !== item.id) {
    cue = { id: item.id, time: 0, playing: false }
  }
  inPreview = item
  useBroadcastStore.getState().setPreviewMedia(toPayload(item))
}
