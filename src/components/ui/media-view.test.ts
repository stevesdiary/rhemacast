import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { MediaView } from "./media-view"
import type { MediaPayload } from "@/types"

const video: MediaPayload = {
  id: "v",
  name: "clip.mp4",
  url: "asset://localhost/clip.mp4",
  kind: "video",
  fit: "fit",
  loop: false,
  volume: 1,
  paused: false,
  startAt: 0,
  startToken: 1,
}

describe("MediaView video", () => {
  it("never plays or makes sound by itself in a panel", () => {
    const html = renderToStaticMarkup(
      createElement(MediaView, { media: video, aspect: 16 / 9 })
    )
    expect(html).toContain("muted")
    expect(html).not.toMatch(/autoplay|loop/i)
  })
})
