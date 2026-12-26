import { describe, expect, it } from "vitest"
import { fitRect } from "./media-fit"

const square = { width: 1000, height: 1000 }
const screen = { width: 1920, height: 1080 }

describe("fitRect", () => {
  it("fit shows the whole picture with bars", () => {
    expect(fitRect(square, screen, "fit")).toEqual({ x: 420, y: 0, width: 1080, height: 1080 })
  })
  it("fill covers the screen and crops", () => {
    expect(fitRect(square, screen, "fill")).toEqual({ x: 0, y: -420, width: 1920, height: 1920 })
  })
  it("stretch covers the screen exactly", () => {
    expect(fitRect(square, screen, "stretch")).toEqual({ x: 0, y: 0, width: 1920, height: 1080 })
  })
  it("draws nothing for a source with no size", () => {
    expect(fitRect({ width: 0, height: 0 }, screen, "fill")).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
})
