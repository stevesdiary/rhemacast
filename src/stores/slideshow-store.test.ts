import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MediaItem } from "@/types"

vi.mock("@tauri-apps/api/event", () => ({ emitTo: vi.fn(async () => {}) }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => []),
  convertFileSrc: (path: string) => path,
}))

const item = (id: string, kind: MediaItem["kind"] = "image"): MediaItem => ({
  id, path: `/m/${id}`, name: id, kind, fit: "fit",
})
const slides = [item("a"), item("b"), item("c")]

async function setup() {
  const { useSlideshowStore } = await import("./slideshow-store")
  const { useBroadcastStore } = await import("./broadcast-store")
  const { useMediaStore } = await import("./media-store")
  return { show: useSlideshowStore, broadcast: useBroadcastStore, media: useMediaStore }
}

describe("slideshow", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  it("shows the first picture and advances on time", async () => {
    const { show, broadcast } = await setup()
    show.getState().start(slides, 8, false)
    expect(broadcast.getState().liveMedia?.id).toBe("a")

    vi.advanceTimersByTime(8000)

    expect(broadcast.getState().liveMedia?.id).toBe("b")
    expect(show.getState().active).toBe(true)
  })

  it("wraps around when looping", async () => {
    const { show, broadcast } = await setup()
    show.getState().start(slides, 1, true)

    vi.advanceTimersByTime(3000)

    expect(broadcast.getState().liveMedia?.id).toBe("a")
  })

  it("stops on the last slide when not looping", async () => {
    const { show, broadcast } = await setup()
    show.getState().start(slides, 1, false)

    vi.advanceTimersByTime(10_000)

    expect(broadcast.getState().liveMedia?.id).toBe("c")
    expect(show.getState().active).toBe(false)
  })

  it("restarts the wait after a manual step", async () => {
    const { show, broadcast } = await setup()
    show.getState().start(slides, 8, false)
    vi.advanceTimersByTime(7000)

    show.getState().next()
    vi.advanceTimersByTime(7000)

    expect(broadcast.getState().liveMedia?.id).toBe("b")
    show.getState().prev()
    expect(broadcast.getState().liveMedia?.id).toBe("a")
  })

  it("skips anything that is not a picture or is missing", async () => {
    const { show, broadcast, media } = await setup()
    media.setState({ missing: new Set(["/m/a"]) })

    show.getState().start([item("a"), item("v", "video"), item("b")], 1, true)
    expect(broadcast.getState().liveMedia?.id).toBe("b")
    vi.advanceTimersByTime(1000)

    expect(broadcast.getState().liveMedia?.id).toBe("b")
  })

  it.each([
    ["text is presented", (b: Awaited<ReturnType<typeof setup>>["broadcast"]) =>
      b.getState().setLiveVerse({ reference: "r", segments: [] })],
    ["another item is presented", (b: Awaited<ReturnType<typeof setup>>["broadcast"]) =>
      b.getState().setLiveMedia({ ...b.getState().liveMedia!, id: "other" })],
    ["Go live is switched off", (b: Awaited<ReturnType<typeof setup>>["broadcast"]) =>
      b.getState().setLive(false)],
  ])("stops when %s", async (_, interrupt) => {
    const { show, broadcast } = await setup()
    show.getState().start(slides, 1, true)

    interrupt(broadcast)
    const after = broadcast.getState().liveMedia?.id
    vi.advanceTimersByTime(5000)

    expect(show.getState().active).toBe(false)
    expect(broadcast.getState().liveMedia?.id).toBe(after)
  })

  it("leaves the operator's preview alone", async () => {
    const { show, broadcast } = await setup()
    const lyric = { reference: "next song", segments: [] }
    broadcast.getState().setPreviewVerse(lyric)

    show.getState().start(slides, 1, true)
    vi.advanceTimersByTime(2000)

    expect(broadcast.getState().previewVerse).toBe(lyric)
  })

  it("skips a slide that fails to load and does not return to it", async () => {
    const { show, broadcast } = await setup()
    show.getState().start(slides, 8, true)
    const fail = () => {
      const { id, startToken } = broadcast.getState().liveMedia!
      broadcast.getState().setMediaStatus({
        id, startToken, playing: false, ended: false, time: 0, duration: 0, error: "broken",
      })
    }

    fail()
    expect(broadcast.getState().liveMedia?.id).toBe("b")
    expect(show.getState().items.map((i) => i.id)).toEqual(["b", "c"])
    fail()
    fail()

    expect(show.getState().active).toBe(false)
  })

  it("checks the disk again before starting", async () => {
    const { show, broadcast, media } = await setup()
    const { invoke } = await import("@tauri-apps/api/core")
    media.setState({ items: slides })
    vi.mocked(invoke).mockResolvedValueOnce(["/m/a"])

    await show.getState().startChecked(slides, 8, false)

    expect(broadcast.getState().liveMedia?.id).toBe("b")
  })

  it("holds auto-present while it runs", async () => {
    const { show } = await setup()
    const { canAutoPresent } = await import("@/lib/auto-present-gate")
    show.getState().start(slides, 8, false)

    expect(canAutoPresent()).toBe(false)
  })
})
