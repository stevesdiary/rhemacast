import { beforeEach, describe, expect, it, vi } from "vitest"
import { toSongRenderData } from "@/lib/song-slides"

const emitToMock = vi.fn()
vi.mock("@tauri-apps/api/event", () => ({ emitTo: emitToMock }))

const verse = { reference: "John 3:16", segments: [{ text: "For God" }] }
const song = toSongRenderData("Amazing Grace", "Verse 1", "Amazing grace")

const lastTheme = () => emitToMock.mock.lastCall?.[2].theme.id

async function liveStore() {
  const { useBroadcastStore } = await import("./broadcast-store")
  const [bible, songs, other] = useBroadcastStore.getState().themes
  useBroadcastStore.setState({ isLive: true })
  useBroadcastStore.getState().setActiveTheme(bible.id)
  return { store: useBroadcastStore, bible, songs, other }
}

describe("song theme", () => {
  beforeEach(() => {
    emitToMock.mockReset()
    emitToMock.mockResolvedValue(undefined)
    vi.resetModules()
  })

  it("shows songs in the output's own theme until one is chosen", async () => {
    const { store, bible } = await liveStore()
    store.getState().setLiveVerse(song)
    expect(lastTheme()).toBe(bible.id)
  })

  it("shows songs in the song theme and Scripture in the main one", async () => {
    const { store, bible, songs } = await liveStore()
    store.getState().setSongTheme(songs.id)
    store.getState().setLiveVerse(song)
    expect(lastTheme()).toBe(songs.id)
    store.getState().setLiveVerse(verse)
    expect(lastTheme()).toBe(bible.id)
  })

  it("keeps the song theme when the main theme changes", async () => {
    const { store, songs, other } = await liveStore()
    store.getState().setSongTheme(songs.id)
    store.getState().setLiveVerse(song)
    store.getState().setActiveTheme(other.id)
    expect(lastTheme()).toBe(songs.id)
    store.getState().setLiveVerse(verse)
    expect(lastTheme()).toBe(other.id)
  })

  it("changes a song on air as soon as the song theme changes", async () => {
    const { store, bible, songs, other } = await liveStore()
    store.getState().setSongTheme(songs.id)
    store.getState().setLiveVerse(song)
    store.getState().setSongTheme(other.id)
    expect(lastTheme()).toBe(other.id)
    store.getState().setSongTheme(null)
    expect(lastTheme()).toBe(bible.id)
  })

  it("sends theme edits only while that theme is showing", async () => {
    const { store, songs } = await liveStore()
    store.getState().setOutputStatus("main", {
      previewOpen: true,
      ndiActive: false,
    })
    store.getState().setSongTheme(songs.id)
    store.getState().setLiveVerse(verse)
    store.getState().startEditing(songs.id)
    emitToMock.mockClear()
    store.getState().updateDraft({ name: "a" })
    expect(emitToMock).not.toHaveBeenCalled()

    await new Promise((resolve) => setTimeout(resolve, 150))
    store.getState().setLiveVerse(song)
    emitToMock.mockClear()
    store.getState().updateDraft({ name: "b" })
    expect(emitToMock.mock.lastCall?.[2].theme.name).toBe("b")
  })

  it("follows a customised built-in, and lets go of a deleted theme", async () => {
    const { store, bible, songs } = await liveStore()
    store.getState().setSongTheme(songs.id)
    store.getState().startEditing(songs.id)
    store.getState().saveDraft()
    const copy = store.getState().themes.at(-1)!
    expect(copy.id).not.toBe(songs.id)
    expect(store.getState().outputs[0].songThemeId).toBe(copy.id)

    store.getState().deleteTheme(copy.id)
    expect(store.getState().outputs[0].songThemeId).toBeUndefined()
    store.getState().setLiveVerse(song)
    expect(lastTheme()).toBe(bible.id)
  })
})
