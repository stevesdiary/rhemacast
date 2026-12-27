import type { ElementBox } from "@/types/broadcast"

/** Lines of the frame a text box lines up with, in percent of the frame. */
export interface AlignmentGuides {
  vertical: number[]
  horizontal: number[]
}

/** The frame's edges and centre. */
const FRAME_LINES = [0, 50, 100]

/** Positions are saved to two decimals, so an aligned one can be this far off. */
const ALIGNED = 0.02

/** The start, centre and end of a box along one axis. */
const anchors = (start: number, size: number) => [
  start,
  start + size / 2,
  start + size,
]

const linesFor = (start: number, size: number) =>
  FRAME_LINES.filter((line) =>
    anchors(start, size).some((a) => Math.abs(a - line) <= ALIGNED)
  )

/** The frame lines this box touches or is centred on. */
export function alignmentGuides(box: ElementBox): AlignmentGuides {
  return {
    vertical: linesFor(box.x, box.width),
    horizontal: linesFor(box.y, box.height),
  }
}

/** `start`, moved onto the closest frame line within `reach`, if there is one. */
export function snapToFrame(
  start: number,
  size: number,
  reach: number
): number {
  let best = reach
  let snapped = start
  for (const line of FRAME_LINES) {
    // Like to like: an edge with that edge, the centre with the centre.
    const target = line - (size * line) / 100
    const distance = Math.abs(target - start)
    if (distance <= best) {
      best = distance
      snapped = target
    }
  }
  return snapped
}
