import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/event", () => ({
  emitTo: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => `asset://localhost${path}`,
}))

const video = {
  id: "v",
  path: "/m/a.mp4",
  name: "a.mp4",
  kind: "video",
  fit: "fit",
} as const
const other = { ...video, id: "w", path: "/m/b.mp4", name: "b.mp4" }
const audio = {
  ...video,
  id: "s",
  path: "/m/c.mp3",
  name: "c.mp3",
  kind: "audio",
} as const

async function setup() {
  const { useBroadcastStore } = await import("@/stores/broadcast-store")
  const media = await import("./present-media")
  return { store: useBroadcastStore, ...media }
}

describe("going live from the preview", () => {
  beforeEach(() => vi.resetModules())

  it("starts the output where the preview is, still playing", async () => {
    const { store, previewMedia, reportPreview, presentMedia } = await setup()
    previewMedia(video)
    reportPreview("v", 12.5, true)
    presentMedia(video)
    expect(store.getState().liveMedia).toMatchObject({
      startAt: 12.5,
      paused: false,
    })
  })

  it("starts paused when the preview was never played", async () => {
    const { store, previewMedia, presentMedia } = await setup()
    previewMedia(video)
    presentMedia(video)
    expect(store.getState().liveMedia).toMatchObject({
      startAt: 0,
      paused: true,
    })
  })

  it("plays from the start a file that is not in the preview", async () => {
    const { store, previewMedia, reportPreview, presentMedia } = await setup()
    previewMedia(video)
    reportPreview("v", 12.5, false)
    presentMedia(other)
    expect(store.getState().liveMedia).toMatchObject({
      startAt: 0,
      paused: false,
    })
  })

  it("forgets the position once the preview showed something else", async () => {
    const { store, previewMedia, reportPreview, presentMedia } = await setup()
    previewMedia(video)
    reportPreview("v", 12.5, true)
    previewMedia(other)
    previewMedia(video)
    presentMedia(video)
    expect(store.getState().liveMedia).toMatchObject({
      startAt: 0,
      paused: true,
    })
  })

  it("plays audio, which the preview cannot play, from the start", async () => {
    const { store, previewMedia, presentMedia } = await setup()
    previewMedia(audio)
    presentMedia(audio)
    expect(store.getState().liveMedia).toMatchObject({
      startAt: 0,
      paused: false,
    })
  })

  it("knows which file is in the preview", async () => {
    const { store, previewMedia, previewedItem } = await setup()
    previewMedia(video)
    expect(previewedItem()).toEqual(video)
    store.getState().setPreviewVerse(null)
    expect(previewedItem()).toBeNull()
  })
})
