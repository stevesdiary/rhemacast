import { convertFileSrc } from "@tauri-apps/api/core"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import type { MediaItem, MediaPayload } from "@/types"

let token = 0

function toPayload(item: MediaItem): MediaPayload {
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
    paused: false,
    startAt: 0,
    startToken: token,
  }
}

/** Put a media item on the live output, turning Go live on. */
export function presentMedia(
  item: MediaItem,
  { preview = true }: { preview?: boolean } = {}
): void {
  const store = useBroadcastStore.getState()
  const payload = toPayload(item)
  if (preview) store.setPreviewMedia(payload)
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
  useBroadcastStore.getState().setPreviewMedia(toPayload(item))
}
