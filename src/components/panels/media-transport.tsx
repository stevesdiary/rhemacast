import { RepeatIcon, SquareIcon, Volume2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { LivePlaybackBar } from "./live-playback-bar"

/** Controls for the video or audio on air. */
export function MediaTransport() {
  const media = useBroadcastStore((s) => s.liveMedia)
  const status = useBroadcastStore((s) => s.mediaStatus)
  if (!media || media.kind === "image") return null

  const current = status?.startToken === media.startToken ? status : null
  const store = useBroadcastStore.getState()

  return (
    <div className="shrink-0 border-t border-border px-2 py-1.5">
      <p className="truncate text-[0.6875rem] text-muted-foreground">{media.name}</p>
      {current?.error && <p className="text-[0.625rem] text-destructive">{current.error}</p>}
      <LivePlaybackBar />
      <div className="flex items-center justify-end gap-1.5">
        <Button variant="ghost" size="icon-xs" title="Stop" onClick={() => store.setLiveMedia(null)}>
          <SquareIcon className="size-3" />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          title="Loop"
          aria-pressed={media.loop}
          className={cn(media.loop && "bg-primary/30")}
          onClick={() => store.updateLiveMedia({ loop: !media.loop })}
        >
          <RepeatIcon className="size-3" />
        </Button>
        <Volume2Icon className="size-3 text-muted-foreground" />
        <input
          type="range"
          aria-label="Volume"
          className="w-16"
          min={0}
          max={1}
          step={0.05}
          value={media.volume}
          onChange={(e) => store.updateLiveMedia({ volume: Number(e.target.value) })}
        />
      </div>
    </div>
  )
}
