import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SongWithSections } from "@/types"

const fetchSong = vi.fn()
vi.mock("@/hooks/use-songs", () => ({
  fetchSong: (...args: unknown[]) => fetchSong(...args),
}))

import { openDetectedSong, queueDetectedSong } from "./song-detection-actions"
import { useSongsStore } from "@/stores/songs-store"
import { useQueueStore } from "@/stores/queue-store"

const full: SongWithSections = {
  song: {
    id: 5,
    title: "River Song",
    author: null,
    composer: null,
    copyright: null,
    ccli_number: null,
    themes: [],
  },
  sections: [
    {
      id: 50,
      song_id: 5,
      section_type: "verse",
      section_number: 1,
      lyrics: "mighty river",
      order_index: 1,
    },
  ],
}

describe("song detection actions", () => {
  beforeEach(() => {
    fetchSong.mockReset()
    useSongsStore.setState({ selectedSong: null })
    useQueueStore.setState({ items: [] })
  })

  it("openDetectedSong selects the fetched song and returns true", async () => {
    fetchSong.mockResolvedValueOnce(full)
    await expect(openDetectedSong(5)).resolves.toBe(true)
    expect(fetchSong).toHaveBeenCalledWith(5)
    expect(useSongsStore.getState().selectedSong?.song.id).toBe(5)
  })

  it("openDetectedSong returns false and selects nothing when the song cannot be loaded", async () => {
    fetchSong.mockRejectedValueOnce(new Error("gone"))
    await expect(openDetectedSong(5)).resolves.toBe(false)
    fetchSong.mockResolvedValueOnce(null)
    await expect(openDetectedSong(5)).resolves.toBe(false)
    expect(useSongsStore.getState().selectedSong).toBeNull()
  })

  it("queueDetectedSong adds one whole-song item titled with the song", async () => {
    fetchSong.mockResolvedValueOnce(full)
    await expect(queueDetectedSong(5, "River Song")).resolves.toBe(true)
    const items = useQueueStore.getState().items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      type: "song",
      section: null,
      reference: "River Song",
      source: "manual",
    })
  })

  it("queueDetectedSong returns false and queues nothing on failure", async () => {
    fetchSong.mockRejectedValueOnce(new Error("gone"))
    await expect(queueDetectedSong(5, "River Song")).resolves.toBe(false)
    expect(useQueueStore.getState().items).toHaveLength(0)
  })
})
