import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  SONG_AUTOSAVE_DELAY_MS,
  createAutosaveDebouncer,
  formLoadKey,
} from "./song-autosave"
import type { SongWithSections } from "@/types"

const song = (id: number): SongWithSections => ({
  song: {
    id,
    title: "T",
    author: null,
    composer: null,
    copyright: null,
    ccli_number: null,
    themes: [],
  },
  sections: [],
})

describe("autosave debouncer", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("waits 2 seconds after the last change", () => {
    expect(SONG_AUTOSAVE_DELAY_MS).toBe(2000)
    const save = vi.fn()
    const d = createAutosaveDebouncer()
    d.schedule(save)
    vi.advanceTimersByTime(1999)
    expect(save).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it("typing again restarts the wait and only the latest save runs", () => {
    const first = vi.fn()
    const second = vi.fn()
    const d = createAutosaveDebouncer()
    d.schedule(first)
    vi.advanceTimersByTime(1500)
    d.schedule(second)
    vi.advanceTimersByTime(1500)
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()
    vi.advanceTimersByTime(500)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it("cancel stops a pending save", () => {
    const save = vi.fn()
    const d = createAutosaveDebouncer()
    d.schedule(save)
    d.cancel()
    vi.advanceTimersByTime(5000)
    expect(save).not.toHaveBeenCalled()
    expect(d.isPending()).toBe(false)
  })

  it("flush saves immediately, once, and clears the wait", () => {
    const save = vi.fn()
    const d = createAutosaveDebouncer()
    d.schedule(save)
    expect(d.isPending()).toBe(true)
    d.flush()
    expect(save).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5000)
    expect(save).toHaveBeenCalledTimes(1)
    d.flush() // nothing pending: no-op
    expect(save).toHaveBeenCalledTimes(1)
  })
})

describe("formLoadKey", () => {
  it("is the same for a refreshed copy of the same open song, so the form is not reset mid-typing", () => {
    expect(formLoadKey(song(5), true)).toBe(formLoadKey(song(5), true))
    expect(formLoadKey(song(5), true)).not.toBeNull()
  })

  it("changes when a different song is opened", () => {
    expect(formLoadKey(song(5), true)).not.toBe(formLoadKey(song(6), true))
  })

  it("is null when closed or there is no song, so reopening reloads fresh text", () => {
    expect(formLoadKey(song(5), false)).toBeNull()
    expect(formLoadKey(null, true)).toBeNull()
  })
})
