import { beforeEach, describe, expect, it, vi } from "vitest"

const emitToMock = vi.fn()
vi.mock("@tauri-apps/api/event", () => ({ emitTo: emitToMock }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => []),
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
    id: "2", startToken, playing: true, time: 42, duration: 100, error: null, ...over,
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
