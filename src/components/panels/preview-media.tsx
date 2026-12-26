import { useEffect, useRef, useState } from "react"
import { LivePlaybackBar } from "./live-playback-bar"
import { MediaView } from "@/components/ui/media-view"
import { PlaybackBar } from "@/components/ui/playback-bar"
import { reportPreview } from "@/lib/present-media"
import { isPreviewOnAir } from "@/lib/preview-sync"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { MediaPayload } from "@/types"

/**
 * Previewed media. It plays here alone, when asked to, until it is the file on
 * air; then it follows the output and its controls drive both.
 */
export function PreviewMedia({
  media,
  aspect,
}: {
  media: MediaPayload
  aspect: number
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const [state, setState] = useState({ time: 0, duration: 0, playing: false })
  const synced = useBroadcastStore((s) => isPreviewOnAir(s, media))
  const follow = useBroadcastStore((s) =>
    synced && s.mediaStatus?.startToken === s.liveMedia?.startToken
      ? s.mediaStatus
      : null
  )
  // Only one thing may be heard: what is on air wins.
  const soundOnAir = useBroadcastStore(
    (s) => s.isLive && s.liveMedia !== null && s.liveMedia.kind !== "image"
  )

  // Switching Go live off leaves the preview running. Something else taking
  // the output does not: it would start to sound over it.
  const wasSynced = useRef(synced)
  useEffect(() => {
    if (wasSynced.current && !synced && useBroadcastStore.getState().isLive) {
      ref.current?.pause()
    }
    wasSynced.current = synced
  }, [synced])

  const read = (el: HTMLVideoElement) => {
    const playing = !el.paused && !el.ended
    setState({
      time: el.currentTime,
      duration: Number.isFinite(el.duration) ? el.duration : 0,
      playing,
    })
    reportPreview(media.id, el.ended ? 0 : el.currentTime, playing)
  }
  const seek = (time: number) => {
    if (ref.current) ref.current.currentTime = time
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-1">
      <div className="min-h-0 w-full flex-1">
        <MediaView
          media={media}
          aspect={aspect}
          follow={follow}
          videoRef={ref}
          muted={soundOnAir}
          onPlayback={read}
        />
      </div>
      {synced ? (
        <LivePlaybackBar />
      ) : (
        media.kind === "video" && (
          <PlaybackBar
            {...state}
            onPlayPause={() => {
              const el = ref.current
              if (!el) return
              if (el.paused) void el.play().catch(() => {})
              else el.pause()
            }}
            onRestart={() => {
              ref.current?.pause()
              seek(0)
            }}
            onSeek={seek}
          />
        )
      )}
    </div>
  )
}
