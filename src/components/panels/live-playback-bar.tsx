import { emitTo } from "@tauri-apps/api/event"
import { PlaybackBar } from "@/components/ui/playback-bar"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { outputWindowLabel } from "@/types"
import type { MediaCommand } from "@/types"

function send(command: MediaCommand) {
  for (const output of useBroadcastStore.getState().outputs) {
    void emitTo(outputWindowLabel(output.id), "broadcast:media-control", command).catch(() => {})
  }
}

/** Controls the video or audio on air. */
export function LivePlaybackBar() {
  const media = useBroadcastStore((s) => s.liveMedia)
  const status = useBroadcastStore((s) => s.mediaStatus)
  const isLive = useBroadcastStore((s) => s.isLive)
  if (!media || media.kind === "image") return null

  const current = status?.startToken === media.startToken ? status : null
  const playing = isLive && Boolean(current?.playing)

  return (
    <PlaybackBar
      time={current?.time ?? 0}
      duration={current?.duration ?? 0}
      playing={playing}
      disabled={!isLive}
      onPlayPause={() => send({ type: playing ? "pause" : "play" })}
      onRestart={() => {
        send({ type: "pause" })
        send({ type: "seek", time: 0 })
      }}
      onSeek={(time) => send({ type: "seek", time })}
    />
  )
}
