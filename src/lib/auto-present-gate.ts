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
  /** The video or audio on air has ended or cannot be played. */
  mediaFinished: boolean
}): boolean {
  if (!state.autoLive) return false
  if (!state.isLive) return true
  if (state.slideshowActive) return false
  if (!state.liveMedia || state.liveMedia.kind === "image") return true
  return state.mediaFinished
}

export function canAutoPresent(): boolean {
  const { autoLive, isLive, liveMedia, mediaStatus } =
    useBroadcastStore.getState()
  const mediaFinished = Boolean(
    mediaStatus &&
      mediaStatus.startToken === liveMedia?.startToken &&
      (mediaStatus.ended || mediaStatus.error)
  )
  const slideshowActive = useSlideshowStore.getState().active
  return autoPresentAllowed({
    autoLive,
    isLive,
    liveMedia,
    slideshowActive,
    mediaFinished,
  })
}
