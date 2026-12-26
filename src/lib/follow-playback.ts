/** Keep a muted panel copy of a video in step with what the output plays. */
export function followPlayback(
  el: Pick<HTMLVideoElement, "currentTime" | "paused" | "play" | "pause">,
  status: { time: number; playing: boolean }
): void {
  // Small drift is left alone: seeking every report would stutter.
  if (Math.abs(el.currentTime - status.time) > 0.5) el.currentTime = status.time
  if (!status.playing) el.pause()
  else if (el.paused) void el.play().catch(() => {})
}
