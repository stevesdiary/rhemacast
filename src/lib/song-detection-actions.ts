import { fetchSong } from "@/hooks/use-songs"
import { useSongsStore } from "@/stores/songs-store"
import { useQueueStore } from "@/stores/queue-store"
import type { SongWithSections } from "@/types"

async function load(songId: number): Promise<SongWithSections | null> {
  try {
    return await fetchSong(songId)
  } catch {
    return null
  }
}

/** Open a detected song in the Songs panel. False when it can't be loaded. */
export async function openDetectedSong(songId: number): Promise<boolean> {
  const song = await load(songId)
  if (!song) return false
  useSongsStore.getState().selectSong(song)
  return true
}

/** Add a detected song, whole, to the schedule. False when it can't be loaded. */
export async function queueDetectedSong(
  songId: number,
  title: string
): Promise<boolean> {
  const song = await load(songId)
  if (!song) return false
  useQueueStore.getState().addItem({
    id: crypto.randomUUID(),
    type: "song",
    song,
    section: null,
    reference: title,
    added_at: Date.now(),
    source: "manual",
  })
  return true
}
