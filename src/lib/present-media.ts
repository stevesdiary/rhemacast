import { convertFileSrc } from "@tauri-apps/api/core"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { MediaItem, MediaPayload } from "@/types"

let token = 0

function toPayload(item: MediaItem): MediaPayload {
  token += 1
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
export function presentMedia(item: MediaItem): void {
  const store = useBroadcastStore.getState()
  const payload = toPayload(item)
  store.setPreviewMedia(payload)
  store.setLiveMedia(payload)
  if (!store.isLive) store.setLive(true)
}

/** Show a media item in the program preview without making it live. */
export function previewMedia(item: MediaItem): void {
  useBroadcastStore.getState().setPreviewMedia(toPayload(item))
}
