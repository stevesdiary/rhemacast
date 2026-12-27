import { describe, expect, it, vi } from "vitest"
import { drawVideoBackground } from "./theme-video"

const rect = { x: 0, y: 0, width: 1920, height: 1080 }

describe("drawVideoBackground", () => {
  it("covers the frame with the video, cropping rather than leaving bars", () => {
    const drawImage = vi.fn()
    const video = { videoWidth: 1080, videoHeight: 1080 } as HTMLVideoElement
    drawVideoBackground({ drawImage } as never, video, rect)
    expect(drawImage).toHaveBeenCalledWith(video, 0, -420, 1920, 1920)
  })

  it("fills black while the video is not ready", () => {
    const ctx = { fillRect: vi.fn(), fillStyle: "" }
    drawVideoBackground(ctx as never, null, rect)
    expect(ctx.fillStyle).toBe("#000")
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 1920, 1080)
  })
})
