import { describe, expect, it } from "vitest"
import { createFrameThrottle } from "./frame-throttle"

const sentInOneSecond = (sourceFps: number, targetFps: number) => {
  const due = createFrameThrottle()
  let sent = 0
  for (let i = 0; i < sourceFps; i++) {
    if (due((i * 1000) / sourceFps, targetFps)) sent++
  }
  return sent
}

describe("frame throttle", () => {
  it("passes every frame at the matching rate", () => {
    expect(sentInOneSecond(30, 30)).toBe(30)
  })
  it("thins a faster video to the output rate", () => {
    expect(sentInOneSecond(30, 24)).toBe(24)
    expect(sentInOneSecond(60, 30)).toBe(30)
  })
  it("does not burst after a pause", () => {
    const due = createFrameThrottle()
    due(0, 30)
    const after = [5000, 5001, 5002].filter((t) => due(t, 30))
    expect(after.length).toBeLessThanOrEqual(2)
  })
})
