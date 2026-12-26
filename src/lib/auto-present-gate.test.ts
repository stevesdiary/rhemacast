import { describe, expect, it } from "vitest"
import { autoPresentAllowed } from "./auto-present-gate"

const video = { kind: "video" } as const
const image = { kind: "image" } as const
const base = { autoLive: true, isLive: true, liveMedia: null, slideshowActive: false }

describe("autoPresentAllowed", () => {
  it("is off when Auto is off", () => {
    expect(autoPresentAllowed({ ...base, autoLive: false })).toBe(false)
  })
  it("holds while video, audio or a slideshow is on air", () => {
    expect(autoPresentAllowed({ ...base, liveMedia: video })).toBe(false)
    expect(autoPresentAllowed({ ...base, liveMedia: { kind: "audio" } })).toBe(false)
    expect(autoPresentAllowed({ ...base, liveMedia: image, slideshowActive: true })).toBe(false)
  })
  it("lets a verse replace a still picture", () => {
    expect(autoPresentAllowed({ ...base, liveMedia: image })).toBe(true)
  })
  it("is not held by media that is not on air", () => {
    expect(autoPresentAllowed({ ...base, isLive: false, liveMedia: video })).toBe(true)
  })
})
