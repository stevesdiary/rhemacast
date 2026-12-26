import { describe, expect, it, vi } from "vitest"
import { createMediaPlayer } from "./media-player"
import type { MediaPayload, MediaStatus } from "@/types"

class FakeElement extends EventTarget {
  src = ""
  crossOrigin: string | null = null
  loop = false
  muted = false
  volume = 1
  currentTime = 0
  duration = 100
  paused = true
  ended = false
  error: { code: number } | null = null
  play = vi.fn(async () => void (this.paused = false))
  pause = vi.fn(() => void (this.paused = true))
  load = vi.fn()
  removeAttribute = vi.fn(() => void (this.src = ""))
  fire(type: string) {
    this.dispatchEvent(new Event(type))
  }
}

const payload = (over: Partial<MediaPayload> = {}): MediaPayload => ({
  id: "a",
  name: "a.mp4",
  url: "asset://a.mp4",
  kind: "video",
  fit: "fit",
  loop: false,
  volume: 1,
  paused: false,
  startAt: 0,
  startToken: 1,
  ...over,
})

function setup(audible = true) {
  const elements: FakeElement[] = []
  const frames: unknown[] = []
  const statuses: MediaStatus[] = []
  const player = createMediaPlayer({
    audible,
    createElement: () => {
      const el = new FakeElement()
      elements.push(el)
      return el as unknown as HTMLMediaElement
    },
    onFrame: (el) => frames.push(el),
    onStatus: (s) => statuses.push(s),
  })
  return { player, elements, frames, statuses }
}

describe("media player", () => {
  it("does not restart when the same presentation is sent again", () => {
    const { player, elements } = setup()
    player.load(payload())
    player.load(payload({ loop: true, volume: 0.5 }))

    expect(elements).toHaveLength(1)
    expect(elements[0].loop).toBe(true)
    expect(elements[0].volume).toBe(0.5)
  })

  it("restarts for a new presentation of the same file", () => {
    const { player, elements } = setup()
    player.load(payload())
    player.load(payload({ startToken: 2 }))

    expect(elements).toHaveLength(2)
    expect(elements[0].pause).toHaveBeenCalled()
  })

  it("ignores a late load of the previous item", () => {
    const { player, elements, frames } = setup()
    player.load(payload())
    player.load(payload({ id: "b", startToken: 2 }))

    elements[0].fire("loadeddata")

    expect(frames).toEqual([])
  })

  it("joins mid-playback at the given position", () => {
    const { player, elements } = setup()
    player.load(payload({ startAt: 42 }))

    expect(elements[0].currentTime).toBe(42)
    expect(elements[0].play).toHaveBeenCalled()
  })

  it("stays paused when joining a paused item", () => {
    const { player, elements } = setup()
    player.load(payload({ paused: true }))

    expect(elements[0].play).not.toHaveBeenCalled()
  })

  it("reports a file that cannot be played", () => {
    const { player, elements, statuses } = setup()
    player.load(payload())
    elements[0].error = { code: 4 }

    elements[0].fire("error")

    expect(statuses.at(-1)).toMatchObject({ id: "a", startToken: 1, playing: false })
    expect(statuses.at(-1)?.error).toBeTruthy()
  })

  it("releases the file on stop and ignores what it says afterwards", () => {
    const { player, elements, statuses } = setup()
    player.load(payload())

    player.load(null)
    elements[0].fire("error")

    expect(elements[0].pause).toHaveBeenCalled()
    expect(elements[0].src).toBe("")
    expect(statuses).toEqual([])
  })

  it("is silent on every output but the audible one", () => {
    const { player, elements } = setup(false)
    player.load(payload())

    expect(elements[0].muted).toBe(true)
  })

  it("obeys transport commands", () => {
    const { player, elements } = setup()
    player.load(payload())

    player.command({ type: "pause" })
    player.command({ type: "seek", time: 12 })

    expect(elements[0].paused).toBe(true)
    expect(elements[0].currentTime).toBe(12)
  })
})

describe("end of playback", () => {
  it("says when the file has played to the end", () => {
    const { player, elements, statuses } = setup()
    player.load(payload())
    elements[0].ended = true

    elements[0].fire("ended")

    expect(statuses.at(-1)).toMatchObject({ ended: true, playing: false })
  })
})
