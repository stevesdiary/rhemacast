import { useBroadcastStore } from "@/stores/broadcast-store"
import { useSlideshowStore } from "@/stores/slideshow-store"
import type { MediaKind } from "@/types/media"

/**
 * Whether something may reach the live output on its own (a detection, a
 * single click). Held while video, audio or a slideshow is on air, so it is
 * never cut off.
 */
export function autoPresentAllowed(state: {
  autoLive: boolean
  isLive: boolean
  liveMedia: { kind: MediaKind } | null
  slideshowActive: boolean
}): boolean {
  if (!state.autoLive) return false
  if (!state.isLive) return true
  if (state.slideshowActive) return false
  return !state.liveMedia || state.liveMedia.kind === "image"
}

export function canAutoPresent(): boolean {
  const { autoLive, isLive, liveMedia } = useBroadcastStore.getState()
  const slideshowActive = useSlideshowStore.getState().active
  return autoPresentAllowed({ autoLive, isLive, liveMedia, slideshowActive })
}
