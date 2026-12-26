import { emitTo } from "@tauri-apps/api/event"
import { PauseIcon, PlayIcon, RepeatIcon, SquareIcon, Volume2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { outputWindowLabel } from "@/types"
import type { MediaCommand } from "@/types"

function send(command: MediaCommand) {
  for (const output of useBroadcastStore.getState().outputs) {
    void emitTo(outputWindowLabel(output.id), "broadcast:media-control", command).catch(() => {})
  }
}

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`

/** Controls for the video or audio on air. */
export function MediaTransport() {
  const media = useBroadcastStore((s) => s.liveMedia)
  const status = useBroadcastStore((s) => s.mediaStatus)
  const isLive = useBroadcastStore((s) => s.isLive)
  if (!media || media.kind === "image") return null

  const current = status?.startToken === media.startToken ? status : null
  const playing = isLive && Boolean(current?.playing)
  const store = useBroadcastStore.getState()

  return (
    <div className="shrink-0 border-t border-border px-2 py-1.5">
      <p className="truncate text-[0.6875rem] text-muted-foreground">{media.name}</p>
      {current?.error && <p className="text-[0.625rem] text-destructive">{current.error}</p>}
      <div className="flex items-center gap-1.5">
        <Button
          variant="ghost"
          size="icon-xs"
          title={playing ? "Pause" : "Play"}
          disabled={!isLive}
          onClick={() => send({ type: playing ? "pause" : "play" })}
        >
          {playing ? <PauseIcon className="size-3" /> : <PlayIcon className="size-3" />}
        </Button>
        <Button variant="ghost" size="icon-xs" title="Stop" onClick={() => store.setLiveMedia(null)}>
          <SquareIcon className="size-3" />
        </Button>
        <span className="text-[0.625rem] tabular-nums">{clock(current?.time ?? 0)}</span>
        <input
          type="range"
          aria-label="Seek"
          className="min-w-0 flex-1"
          min={0}
          max={current?.duration || 0}
          step={0.1}
          value={current?.time ?? 0}
          disabled={!isLive || !current?.duration}
          onChange={(e) => send({ type: "seek", time: Number(e.target.value) })}
        />
        <span className="text-[0.625rem] tabular-nums">{clock(current?.duration ?? 0)}</span>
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
