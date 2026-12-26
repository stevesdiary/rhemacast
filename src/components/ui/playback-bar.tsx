import { PauseIcon, PlayIcon, RotateCcwIcon } from "lucide-react"
import { Button } from "@/components/ui/button"

const clock = (seconds: number) => {
  const whole = Math.floor(Math.max(0, seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`
}

/** Playback controls for the operator's screen; outputs never show them. */
export function PlaybackBar({
  time,
  duration,
  playing,
  disabled = false,
  onPlayPause,
  onRestart,
  onSeek,
}: {
  time: number
  duration: number
  playing: boolean
  disabled?: boolean
  onPlayPause: () => void
  onRestart: () => void
  onSeek: (time: number) => void
}) {
  // Counted in whole seconds so elapsed and remaining always add up.
  const remaining = Math.floor(duration) - Math.floor(time)
  return (
    <div className="flex w-full min-w-0 items-center gap-1.5">
      <Button
        variant="ghost"
        size="icon-xs"
        title={playing ? "Pause" : "Play"}
        disabled={disabled}
        onClick={onPlayPause}
      >
        {playing ? <PauseIcon className="size-3" /> : <PlayIcon className="size-3" />}
      </Button>
      <Button variant="ghost" size="icon-xs" title="Restart" disabled={disabled} onClick={onRestart}>
        <RotateCcwIcon className="size-3" />
      </Button>
      <span className="text-[0.625rem] tabular-nums" title="Time elapsed">
        {clock(time)}
      </span>
      <input
        type="range"
        aria-label="Progress"
        className="min-w-0 flex-1"
        min={0}
        max={duration || 0}
        step={0.1}
        value={time}
        disabled={disabled || !duration}
        onChange={(e) => onSeek(Number(e.target.value))}
      />
      <span className="text-[0.625rem] tabular-nums" title="Time remaining">
        -{clock(remaining)}
      </span>
    </div>
  )
}
