import { describe, expect, it } from "vitest"
import { defaultNdiSettings } from "@/types"
import type { BroadcastOutput } from "@/types"
import {
  placeOutput,
  resolveScreens,
  screenKey,
  screenLabel,
  screenSignature,
  type PlacedScreen,
  type Screen,
} from "./output-screens"

const screen = (name: string | null, x: number, width = 1920): Screen => ({
  name,
  position: { x, y: 0 },
  size: { width, height: 1080 },
})
const output = (
  id: string,
  patch: Partial<BroadcastOutput> = {}
): BroadcastOutput => ({
  id,
  name: id,
  type: "display",
  themeId: "t",
  monitorIndex: 0,
  ndi: defaultNdiSettings(),
  ...patch,
})

const laptop = screen("\\\\.\\DISPLAY1", 0, 1536)
const mixer = screen("\\\\.\\DISPLAY2", 1536)
const stage = screen("\\\\.\\DISPLAY3", 3456)

const resolve = (
  outputs: BroadcastOutput[],
  screens: Screen[],
  operator = 0
) => resolveScreens(outputs, screens, operator)

describe("resolveScreens", () => {
  it("sends the default output to the external screen, not the laptop", () => {
    expect(resolve([output("main")], [laptop, mixer]).get("main")).toEqual({
      index: 1,
      problem: null,
    })
  })

  it("finds the external screen when the system lists it first", () => {
    expect(resolve([output("main")], [mixer, laptop], 1).get("main")).toEqual({
      index: 0,
      problem: null,
    })
  })

  it("falls back to the operator's screen when there is no other", () => {
    expect(resolve([output("main")], [laptop]).get("main")).toEqual({
      index: 0,
      problem: "no-external",
    })
  })

  it("keeps an external screen picked before screens were remembered by name", () => {
    const main = output("main", { monitorIndex: 2 })
    expect(resolve([main], [laptop, mixer, stage]).get("main")?.index).toBe(2)
  })

  it("lets an earlier pick keep its screen when another output is automatic", () => {
    const outputs = [output("main"), output("stage", { monitorIndex: 1 })]
    const result = resolve(outputs, [laptop, mixer, stage])
    expect(result.get("stage")?.index).toBe(1)
    expect(result.get("main")?.index).toBe(2)
  })

  it("gives automatic outputs different screens", () => {
    const result = resolve(
      [output("main"), output("two")],
      [laptop, mixer, stage]
    )
    expect(result.get("main")?.index).toBe(1)
    expect(result.get("two")?.index).toBe(2)
  })

  it("follows a chosen screen by name when the order changes", () => {
    const main = output("main", { monitorIndex: 1, monitorName: stage.name! })
    expect(resolve([main], [laptop, stage, mixer]).get("main")).toEqual({
      index: 1,
      problem: null,
    })
    expect(resolve([main], [laptop, mixer, stage]).get("main")?.index).toBe(2)
  })

  it("tells identical screens apart by their place in the list", () => {
    const twin = screen("Monitor #7", 1536)
    const other = screen("Monitor #7", 3456)
    const main = output("main", { monitorIndex: 2, monitorName: "Monitor #7" })
    expect(resolve([main], [laptop, twin, other]).get("main")?.index).toBe(2)
  })

  it("honours the operator's own screen when it was chosen", () => {
    const main = output("main", { monitorName: laptop.name! })
    expect(resolve([main], [laptop, mixer]).get("main")).toEqual({
      index: 0,
      problem: null,
    })
  })

  it("uses the only free external screen when the chosen one is missing", () => {
    const main = output("main", { monitorIndex: 2, monitorName: stage.name! })
    expect(resolve([main], [laptop, mixer]).get("main")).toEqual({
      index: 1,
      problem: "substituted",
    })
  })

  it("does not guess between several screens when the chosen one is missing", () => {
    const main = output("main", { monitorIndex: 3, monitorName: "gone" })
    expect(resolve([main], [laptop, mixer, stage]).get("main")).toEqual({
      index: 0,
      problem: "missing",
    })
  })

  it("does not take a screen another output has chosen", () => {
    const main = output("main", { monitorName: "gone" })
    const two = output("two", { monitorIndex: 1, monitorName: mixer.name! })
    expect(resolve([main, two], [laptop, mixer]).get("main")).toEqual({
      index: 0,
      problem: "missing",
    })
  })

  it("ignores NDI outputs and an empty screen list", () => {
    const ndi = output("ndi", { type: "ndi", monitorIndex: 1 })
    const result = resolve([ndi, output("main")], [laptop, mixer])
    expect(result.has("ndi")).toBe(false)
    expect(result.get("main")?.index).toBe(1)
    expect(resolve([output("main")], []).size).toBe(0)
  })
})

describe("placeOutput", () => {
  const none = new Map<string, PlacedScreen>()
  const at = (s: Screen, index: number): PlacedScreen => ({
    index,
    problem: null,
    key: screenKey(s, index),
    signature: screenSignature(s, index),
  })

  it("uses the external screen when the output reserving it is off", () => {
    const outputs = [output("main"), output("two")]
    const placed = placeOutput(outputs[1], outputs, none, [laptop, mixer], 0)
    expect(placed).toMatchObject({ index: 1, problem: null })
  })

  it("does not take the screen of an output that is on air", () => {
    const outputs = [output("main"), output("two")]
    const onAir = new Map([["main", at(mixer, 1)]])
    const placed = placeOutput(outputs[1], outputs, onAir, [laptop, mixer], 0)
    expect(placed).toMatchObject({ index: 0, problem: "no-external" })
  })

  it("stays on its screen when another is plugged in ahead of it", () => {
    const outputs = [output("main")]
    const onAir = new Map([["main", at(mixer, 1)]])
    const placed = placeOutput(
      outputs[0],
      outputs,
      onAir,
      [laptop, stage, mixer],
      0
    )
    expect(placed).toMatchObject({ index: 2, problem: null })
  })

  it("moves to the operator's screen when unplugged, and back again", () => {
    const outputs = [output("main")]
    const onAir = new Map([["main", at(mixer, 1)]])
    const gone = placeOutput(outputs[0], outputs, onAir, [laptop], 0)!
    expect(gone).toMatchObject({ index: 0, problem: "no-external" })
    onAir.set("main", gone)
    const back = placeOutput(outputs[0], outputs, onAir, [laptop, mixer], 0)
    expect(back).toMatchObject({ index: 1, problem: null })
  })

  it("returns to the chosen screen from its replacement", () => {
    const main = output("main", { monitorIndex: 2, monitorName: stage.name! })
    const swap = placeOutput(main, [main], none, [laptop, mixer], 0)!
    expect(swap.problem).toBe("substituted")
    const onAir = new Map([["main", swap]])
    const back = placeOutput(main, [main], onAir, [laptop, mixer, stage], 0)
    expect(back).toMatchObject({ index: 2, problem: null })
  })

  it("stays on a replacement screen when a third one is plugged in", () => {
    const main = output("main", { monitorIndex: 2, monitorName: "gone" })
    const swap = placeOutput(main, [main], none, [laptop, mixer], 0)!
    const onAir = new Map([["main", swap]])
    const after = placeOutput(main, [main], onAir, [laptop, stage, mixer], 0)
    expect(after?.index).toBe(2)
  })

  it("uses the settings being saved, not the stored ones", () => {
    const next = output("main", { monitorIndex: 2, monitorName: stage.name! })
    const placed = placeOutput(
      next,
      [output("main")],
      none,
      [laptop, mixer, stage],
      0
    )
    expect(placed?.index).toBe(2)
  })
})

describe("screen names", () => {
  it("labels screens readably", () => {
    expect(screenLabel(mixer, 1)).toBe("DISPLAY2 · 1920×1080")
    expect(screenLabel(screen(null, 0), 0)).toBe("Display 1 · 1920×1080")
  })

  it("has a key for a screen the system does not name", () => {
    expect(screenKey(screen(null, 0), 2)).toBe("Display 3")
  })
})
