import { useEffect, useRef, type CSSProperties, type RefObject } from "react"
import { MusicIcon } from "lucide-react"
import { followPlayback } from "@/lib/follow-playback"
import type { FitMode, MediaPayload } from "@/types"

const OBJECT_FIT: Record<FitMode, "contain" | "cover" | "fill"> = {
  fit: "contain",
  fill: "cover",
  stretch: "fill",
}

/**
 * A GIF drawn once. The output paints GIFs to a canvas, which only ever shows
 * the first frame, so the panels must not animate them either.
 */
function StillImage({ src, label, style }: { src: string; label: string; style: CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const img = new Image()
    img.onload = () => {
      const canvas = ref.current
      if (!canvas) return
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      canvas.getContext("2d")?.drawImage(img, 0, 0)
    }
    img.src = src
    return () => {
      img.onload = null
    }
  }, [src])
  return <canvas ref={ref} aria-label={label} className="absolute inset-0 h-full w-full" style={style} />
}

function Video({
  src,
  style,
  follow,
  videoRef,
  onPlayback,
  muted = true,
}: {
  videoRef?: RefObject<HTMLVideoElement | null>
  onPlayback?: (el: HTMLVideoElement) => void
  muted?: boolean
  src: string
  style: CSSProperties
  follow?: { time: number; playing: boolean } | null
}) {
  const own = useRef<HTMLVideoElement>(null)
  const ref = videoRef ?? own
  const report = onPlayback && (() => ref.current && onPlayback(ref.current))
  useEffect(() => {
    if (ref.current && follow) followPlayback(ref.current, follow)
  }, [follow, ref])
  return (
    <video
      ref={ref}
      src={src}
      muted={muted}
      playsInline
      onTimeUpdate={report}
      onDurationChange={report}
      onSeeked={report}
      onPlay={report}
      onPause={report}
      preload="metadata"
      // A nudge past zero makes WebKit paint the first frame of a still video.
      onLoadedMetadata={(e) => {
        if (!e.currentTarget.currentTime) e.currentTarget.currentTime = 0.001
      }}
      className="absolute inset-0 h-full w-full"
      style={style}
    />
  )
}

/** How a media item looks on the output, scaled into a panel. */
export function MediaView({
  media,
  aspect,
  follow,
  videoRef,
  onPlayback,
  muted,
}: {
  videoRef?: RefObject<HTMLVideoElement | null>
  onPlayback?: (el: HTMLVideoElement) => void
  /** Panels are silent unless they ask not to be. */
  muted?: boolean
  media: MediaPayload
  aspect: number
  /** Playback on the output, for a video panel to keep step with. */
  follow?: { time: number; playing: boolean } | null
}) {
  const style = { objectFit: OBJECT_FIT[media.fit] }
  return (
    <div className="flex h-full w-full min-h-0 items-center justify-center">
      <div
        className="relative max-h-full w-full overflow-hidden rounded-md bg-black"
        style={{ aspectRatio: aspect }}
      >
        {media.kind === "image" && /\.gif$/i.test(media.name) ? (
          <StillImage src={media.url} label={media.name} style={style} />
        ) : media.kind === "image" ? (
          <img src={media.url} alt={media.name} className="absolute inset-0 h-full w-full" style={style} />
        ) : media.kind === "video" ? (
          <Video
            key={media.url}
            src={media.url}
            style={style}
            follow={follow}
            videoRef={videoRef}
            onPlayback={onPlayback}
            muted={muted}
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-2 text-white/70">
            <MusicIcon className="size-8" />
            <span className="max-w-full truncate text-xs">{media.name}</span>
          </div>
        )}
      </div>
    </div>
  )
}
