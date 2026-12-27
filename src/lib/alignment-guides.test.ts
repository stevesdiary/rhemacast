import { describe, expect, it } from "vitest"
import { alignmentGuides, snapToFrame } from "./alignment-guides"

describe("alignmentGuides", () => {
  it("shows both centre lines for a centred box", () => {
    expect(alignmentGuides({ x: 20, y: 40, width: 60, height: 20 })).toEqual({
      vertical: [50],
      horizontal: [50],
    })
  })

  it("shows the edges a box touches", () => {
    expect(alignmentGuides({ x: 0, y: 80, width: 30, height: 20 })).toEqual({
      vertical: [0],
      horizontal: [100],
    })
  })

  it("shows nothing for a box that is slightly off", () => {
    expect(alignmentGuides({ x: 20.2, y: 41, width: 60, height: 20 })).toEqual({
      vertical: [],
      horizontal: [],
    })
  })

  it("allows for positions rounded to two decimals", () => {
    const width = 33.333
    const x = Math.round(((100 - width) / 2) * 100) / 100
    expect(alignmentGuides({ x, y: 5, width, height: 5 }).vertical).toEqual([50])
  })
})

describe("snapToFrame", () => {
  it("snaps to the centre and edges when close", () => {
    expect(snapToFrame(20.6, 60, 1)).toBe(20)
    expect(snapToFrame(0.4, 60, 1)).toBe(0)
    expect(snapToFrame(39.5, 60, 1)).toBe(40)
  })

  it("leaves a box alone when nothing is close", () => {
    expect(snapToFrame(12, 60, 1)).toBe(12)
  })

  it("takes the closest line when several are in reach", () => {
    expect(snapToFrame(0.9, 98, 2)).toBe(1)
  })
})
