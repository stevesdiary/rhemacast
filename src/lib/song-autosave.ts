import type { SongWithSections } from "@/types"

/** How long typing must pause before a song is autosaved. */
export const SONG_AUTOSAVE_DELAY_MS = 2000

export interface AutosaveDebouncer {
  /** Save after the delay; a newer call replaces the pending one. */
  schedule: (save: () => void) => void
  /** Drop the pending save. */
  cancel: () => void
  /** Run the pending save now (no-op when nothing is pending). */
  flush: () => void
  isPending: () => boolean
}

export function createAutosaveDebouncer(
  delayMs: number = SONG_AUTOSAVE_DELAY_MS
): AutosaveDebouncer {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: (() => void) | null = null

  const cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    pending = null
  }

  return {
    schedule(save) {
      if (timer !== null) clearTimeout(timer)
      pending = save
      timer = setTimeout(() => {
        const run = pending
        timer = null
        pending = null
        run?.()
      }, delayMs)
    },
    cancel,
    flush() {
      const run = pending
      cancel()
      run?.()
    },
    isPending: () => timer !== null,
  }
}

/**
 * Identifies which song an edit form was loaded for. The form must be filled
 * in again only when this key changes: an autosave hands back a refreshed copy
 * of the same song, and resetting then would remount every field and make the
 * cursor jump while the person is typing.
 */
export function formLoadKey(
  song: SongWithSections | null,
  open: boolean
): string | null {
  return open && song ? String(song.song.id) : null
}
