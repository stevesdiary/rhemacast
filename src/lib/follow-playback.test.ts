import { describe, expect, it, vi } from "vitest"
import { followPlayback } from "./follow-playback"

const element = (currentTime: number, paused: boolean) => ({
  currentTime,
  paused,
  play: vi.fn(async () => {}),
  pause: vi.fn(),
})

describe("followPlayback", () => {
  it("plays along and corrects a large drift", () => {
    const el = element(0, true)
    followPlayback(el, { time: 30, playing: true })
    expect(el.currentTime).toBe(30)
    expect(el.play).toHaveBeenCalled()
  })
  it("ignores a small drift", () => {
    const el = element(10.2, false)
    followPlayback(el, { time: 10, playing: true })
    expect(el.currentTime).toBe(10.2)
    expect(el.play).not.toHaveBeenCalled()
  })
  it("pauses with the output", () => {
    const el = element(10, false)
    followPlayback(el, { time: 10, playing: false })
    expect(el.pause).toHaveBeenCalled()
  })
})
