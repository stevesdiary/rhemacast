import { LivePlaybackBar } from "./live-playback-bar"
import { MediaView } from "@/components/ui/media-view"
import { isPreviewOnAir } from "@/lib/preview-sync"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { MediaPayload } from "@/types"

/**
 * Previewed media. It never plays by itself: it is a still until it is the file
 * on air, then it follows the output and its controls drive both.
 */
export function PreviewMedia({
  media,
  aspect,
}: {
  media: MediaPayload
  aspect: number
}) {
  const synced = useBroadcastStore((s) => isPreviewOnAir(s, media))
  const follow = useBroadcastStore((s) =>
    synced && s.mediaStatus?.startToken === s.liveMedia?.startToken
      ? s.mediaStatus
      : null
  )

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-1">
      <div className="min-h-0 w-full flex-1">
        {/* Keyed so letting go of the output leaves a still, not a runaway. */}
        <MediaView
          key={synced ? "on-air" : "still"}
          media={media}
          aspect={aspect}
          follow={follow}
        />
      </div>
      {synced ? (
        <LivePlaybackBar />
      ) : (
        media.kind !== "image" && (
          <p className="text-center text-[0.625rem] text-muted-foreground">
            Go live to play
          </p>
        )
      )}
    </div>
  )
}
