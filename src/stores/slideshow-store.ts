import { create } from "zustand"
import { presentMedia } from "@/lib/present-media"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import type { MediaItem } from "@/types"

interface SlideshowState {
  active: boolean
  index: number
  items: MediaItem[]
  seconds: number
  loop: boolean
  start: (items: MediaItem[], seconds: number, loop: boolean) => void
  /** `start`, after checking the files are still on disk. */
  startChecked: (
    items: MediaItem[],
    seconds: number,
    loop: boolean
  ) => Promise<void>
  next: () => void
  prev: () => void
  stop: () => void
  /** Drop the slide on screen, which could not be loaded. */
  skipFailed: () => void
}

let timer: ReturnType<typeof setTimeout> | null = null

function clearTimer() {
  if (timer) clearTimeout(timer)
  timer = null
}

export const useSlideshowStore = create<SlideshowState>((set, get) => {
  const show = (index: number) => {
    const { items, seconds, loop } = get()
    set({ index })
    // The preview is left for the operator to line up what comes next.
    presentMedia(items[index], { preview: false })
    clearTimer()
    if (!loop && index === items.length - 1) return set({ active: false })
    timer = setTimeout(() => get().next(), seconds * 1000)
  }

  const step = (by: number) => {
    const { active, index, items, loop } = get()
    if (!active) return
    const target = index + by
    if (!loop && (target < 0 || target >= items.length)) return
    show((target + items.length) % items.length)
  }

  return {
    active: false,
    index: 0,
    items: [],
    seconds: 8,
    loop: false,
    start: (all, seconds, loop) => {
      const { missing } = useMediaStore.getState()
      const items = all.filter((i) => i.kind === "image" && !missing.has(i.path))
      if (items.length === 0) return
      set({ active: true, items, seconds: Math.max(1, seconds || 8), loop })
      show(0)
    },
    startChecked: async (all, seconds, loop) => {
      const revision = useBroadcastStore.getState().liveRevision
      await useMediaStore.getState().refreshAccess().catch(() => {})
      if (revision !== useBroadcastStore.getState().liveRevision) return
      get().start(all, seconds, loop)
    },
    skipFailed: () => {
      const { active, index, items, loop } = get()
      if (!active) return
      const rest = items.filter((_, i) => i !== index)
      if (rest.length === 0 || (!loop && index >= rest.length)) return get().stop()
      set({ items: rest })
      show(index % rest.length)
    },
    next: () => step(1),
    prev: () => step(-1),
    stop: () => {
      clearTimer()
      set({ active: false })
    },
  }
})

// Anything else taking the screen, or going off air, ends the slideshow.
useBroadcastStore.subscribe((state, prev) => {
  const { active, items, index, stop } = useSlideshowStore.getState()
  if (!active) return
  const offAir = prev.isLive && !state.isLive
  const replaced =
    state.liveMedia !== prev.liveMedia && state.liveMedia?.id !== items[index]?.id
  if (offAir || replaced) return stop()
  if (state.mediaStatus !== prev.mediaStatus && state.mediaStatus?.error) {
    useSlideshowStore.getState().skipFailed()
  }
})
