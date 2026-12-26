/**
 * Thin a stream of video frames to the NDI output rate. Returns whether the
 * frame arriving at `now` (ms) should be sent.
 */
export function createFrameThrottle() {
  let due = 0
  return (now: number, fps: number): boolean => {
    const interval = 1000 / fps
    // 2ms of slack: frame callbacks jitter around their nominal time.
    if (now + 2 < due) return false
    // Never owe more than one frame, so a pause is not followed by a burst.
    due = Math.max(due, now - interval) + interval
    return true
  }
}
