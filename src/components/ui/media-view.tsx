import { MusicIcon } from "lucide-react"
import type { FitMode, MediaPayload } from "@/types"

const OBJECT_FIT: Record<FitMode, "contain" | "cover" | "fill"> = {
  fit: "contain",
  fill: "cover",
  stretch: "fill",
}

/** How a media item looks on the output, scaled into a panel. */
export function MediaView({
  media,
  aspect,
}: {
  media: MediaPayload
  aspect: number
}) {
  const style = { objectFit: OBJECT_FIT[media.fit] }
  return (
    <div className="flex h-full w-full min-h-0 items-center justify-center">
      <div
        className="relative max-h-full w-full overflow-hidden rounded-md bg-black"
        style={{ aspectRatio: aspect }}
      >
        {media.kind === "image" ? (
          <img src={media.url} alt={media.name} className="absolute inset-0 h-full w-full" style={style} />
        ) : media.kind === "video" ? (
          <video
            key={media.url}
            src={media.url}
            muted
            preload="metadata"
            className="absolute inset-0 h-full w-full"
            style={style}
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
