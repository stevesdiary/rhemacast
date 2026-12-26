import { beforeEach, describe, expect, it, vi } from "vitest"

const emitToMock = vi.fn()
vi.mock("@tauri-apps/api/event", () => ({ emitTo: emitToMock }))
const invokeMock = vi.fn()
vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}))

const verse = { reference: "John 3:16", segments: [{ text: "For God so loved" }] }
const image = {
  id: "1",
  path: "/m/a #1.png",
  name: "a #1.png",
  kind: "image",
  fit: "fill",
} as const

async function setup() {
  const { useBroadcastStore } = await import("./broadcast-store")
  const media = await import("@/lib/present-media")
  return { store: useBroadcastStore, ...media }
}

const lastPayload = () => emitToMock.mock.calls.at(-1)?.[2]

describe("broadcast store media", () => {
  beforeEach(() => {
    vi.resetModules()
    emitToMock.mockReset()
    emitToMock.mockResolvedValue(undefined)
  })

  it("presenting media replaces the text and turns Go live on", async () => {
    const { store, presentMedia } = await setup()
    store.getState().setLiveVerse(verse, { id: 1 } as never)

    presentMedia(image)

    const s = store.getState()
    expect(s.isLive).toBe(true)
    expect(s.liveVerse).toBeNull()
    expect(s.liveSourceVerse).toBeNull()
    expect(lastPayload().media).toMatchObject({
      fit: "fill",
      kind: "image",
      url: "asset://localhost/%2Fm%2Fa%20%231.png",
    })
  })

  it("presenting text stops the media", async () => {
    const { store, presentMedia } = await setup()
    presentMedia(image)

    store.getState().setLiveVerse(verse)

    expect(store.getState().liveMedia).toBeNull()
    expect(lastPayload().media).toBeNull()
  })

  it("sends no media while not live", async () => {
    const { store, presentMedia } = await setup()
    presentMedia(image)

    store.getState().setLive(false)

    expect(lastPayload().media).toBeNull()
  })

  it("gives each presentation a new start token", async () => {
    const { store, presentMedia } = await setup()
    presentMedia(image)
    const first = store.getState().liveMedia!.startToken
    presentMedia(image)

    expect(store.getState().liveMedia!.startToken).not.toBe(first)
  })

  it("previewing a verse clears previewed media", async () => {
    const { store, previewMedia } = await setup()
    previewMedia(image)
    expect(store.getState().previewMedia).not.toBeNull()
    expect(store.getState().liveMedia).toBeNull()

    store.getState().setPreviewVerse(verse)

    expect(store.getState().previewMedia).toBeNull()
  })
})

const video = { id: "2", path: "/m/v.mp4", name: "v.mp4", kind: "video", fit: "fit" } as const

describe("broadcast store playback position", () => {
  beforeEach(() => {
    vi.resetModules()
    emitToMock.mockReset()
    emitToMock.mockResolvedValue(undefined)
  })

  const status = (startToken: number, over = {}) => ({
    id: "2", startToken, playing: true, ended: false, time: 42, duration: 100, error: null, ...over,
  })

  it("sends a late output to the current position", async () => {
    const { store, presentMedia } = await setup()
    presentMedia(video)
    store.getState().setMediaStatus(status(store.getState().liveMedia!.startToken))

    store.getState().syncBroadcastOutputFor("main")

    expect(lastPayload().media).toMatchObject({ startAt: 42, paused: false })
  })

  it("ignores the position of an earlier presentation", async () => {
    const { store, presentMedia } = await setup()
    presentMedia(video)
    const old = store.getState().liveMedia!.startToken
    presentMedia(video)

    store.getState().setMediaStatus(status(old))
    store.getState().syncBroadcastOutputFor("main")

    expect(lastPayload().media).toMatchObject({ startAt: 0, paused: false })
  })

  it("comes back paused after Go live is switched off and on", async () => {
    const { store, presentMedia } = await setup()
    presentMedia(video)
    store.getState().setMediaStatus(status(store.getState().liveMedia!.startToken))

    store.getState().setLive(false)
    store.getState().setLive(true)

    expect(lastPayload().media).toMatchObject({ startAt: 42, paused: true })
  })
})

describe("review fixes", () => {
  beforeEach(() => {
    vi.resetModules()
    emitToMock.mockReset()
    emitToMock.mockResolvedValue(undefined)
    invokeMock.mockReset()
    invokeMock.mockResolvedValue([])
  })

  const onAir = async () => true

  it("goes live in one message, so none can overtake it", async () => {
    const { presentMedia } = await setup()

    presentMedia(video)

    expect(emitToMock).toHaveBeenCalledTimes(1)
    expect(lastPayload().media).not.toBeNull()
  })

  it("does not reuse start tokens after the window reloads", async () => {
    const first = await setup()
    first.presentMedia(video)
    const before = first.store.getState().liveMedia!.startToken
    vi.resetModules()
    await new Promise((r) => setTimeout(r, 2))

    const second = await setup()
    second.presentMedia(video)

    expect(second.store.getState().liveMedia!.startToken).toBeGreaterThan(before)
  })

  it("stays paused when a late status arrives off air", async () => {
    const { store, presentMedia } = await setup()
    presentMedia(video)
    const startToken = store.getState().liveMedia!.startToken
    store.getState().setLive(false)

    store.getState().setMediaStatus({
      id: "2", startToken, playing: true, ended: false, time: 5, duration: 9, error: null,
    })

    expect(store.getState().mediaStatus?.playing).toBe(false)
  })

  it("a verse still being looked up does not cut off media just started", async () => {
    let answer: (v: unknown) => void = () => {}
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_verse" ? new Promise((r) => (answer = r)) : Promise.resolve([])
    )
    const { store, presentMedia } = await setup()
    const { presentVerse } = await import("@/hooks/use-broadcast")
    const pending = presentVerse({ book_number: 43, chapter: 3, verse: 16, text: "x" } as never)

    presentMedia(video)
    answer(null)
    await pending

    expect(store.getState().liveMedia).not.toBeNull()
    expect(store.getState().liveVerse).toBeNull()
  })

  it("releases auto-present when the video ends", async () => {
    const { store, presentMedia } = await setup()
    const { canAutoPresent } = await import("@/lib/auto-present-gate")
    presentMedia(video)
    expect(canAutoPresent()).toBe(false)

    store.getState().setMediaStatus({
      id: "2", startToken: store.getState().liveMedia!.startToken,
      playing: false, ended: true, time: 9, duration: 9, error: null,
    })

    expect(canAutoPresent()).toBe(true)
  })

  it("a slower Go live does not override a newer one", async () => {
    const { store, goLiveWithMedia } = await setup()
    let slow: () => void = () => {}
    const slowCheck = () => new Promise<boolean>((r) => (slow = () => r(true)))

    const first = goLiveWithMedia(video, slowCheck)
    await goLiveWithMedia(image, onAir)
    slow()
    await first

    expect(store.getState().liveMedia?.id).toBe("1")
  })

  it("a slow Go live does not override text presented meanwhile", async () => {
    const { store, goLiveWithMedia } = await setup()
    const pending = goLiveWithMedia(video, onAir)
    store.getState().setLiveVerse(verse)
    await pending

    expect(store.getState().liveMedia).toBeNull()
  })

  it("refuses a file that has gone, and video with no Main output", async () => {
    const { store, goLiveWithMedia } = await setup()
    expect(await goLiveWithMedia(video, async () => false)).toBe("no-output")
    invokeMock.mockResolvedValue([video.path])
    expect(await goLiveWithMedia(video, onAir)).toBe("missing")
    expect(store.getState().liveMedia).toBeNull()
  })
})
