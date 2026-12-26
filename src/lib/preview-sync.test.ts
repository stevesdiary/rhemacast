import { describe, expect, it } from "vitest"
import { isPreviewOnAir } from "./preview-sync"

const live = { isLive: true, liveMedia: { id: "a" } }

describe("isPreviewOnAir", () => {
  it("ties the preview to the output when both show the same file", () => {
    expect(isPreviewOnAir(live, { id: "a", kind: "video" })).toBe(true)
  })

  it("leaves another previewed file independent", () => {
    expect(isPreviewOnAir(live, { id: "b", kind: "video" })).toBe(false)
  })

  it("lets go once off air or stopped", () => {
    expect(
      isPreviewOnAir({ ...live, isLive: false }, { id: "a", kind: "video" })
    ).toBe(false)
    expect(
      isPreviewOnAir(
        { isLive: true, liveMedia: null },
        { id: "a", kind: "video" }
      )
    ).toBe(false)
  })

  it("has nothing to sync for a picture", () => {
    expect(isPreviewOnAir(live, { id: "a", kind: "image" })).toBe(false)
  })
})
