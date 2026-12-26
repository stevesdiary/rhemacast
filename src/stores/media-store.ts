import { create } from "zustand"
import { invoke } from "@tauri-apps/api/core"
import { load, type Store } from "@tauri-apps/plugin-store"
import type { FitMode, MediaItem } from "@/types"
import { mediaKindFromPath } from "@/lib/media-kind"

interface MediaState {
  items: MediaItem[]
  /** Paths that could not be found when access was last asked for. */
  missing: Set<string>
  addPaths: (paths: string[]) => Promise<void>
  remove: (id: string) => void
  setFit: (id: string, fit: FitMode) => void
  /** Re-grant the webview access to the listed files; refreshes `missing`. */
  refreshAccess: () => Promise<void>
}

const allowFiles = (paths: string[]) =>
  invoke<string[]>("allow_media_files", { paths })

export const useMediaStore = create<MediaState>((set, get) => ({
  items: [],
  missing: new Set(),

  addPaths: async (paths) => {
    const known = new Set(get().items.map((i) => i.path))
    const added: MediaItem[] = []
    for (const path of paths) {
      const kind = mediaKindFromPath(path)
      if (!kind || known.has(path)) continue
      known.add(path)
      const name = path.split(/[/\\]/).pop() ?? path
      added.push({ id: crypto.randomUUID(), path, name, kind, fit: "fit" })
    }
    if (added.length === 0) return
    // Access first: an item must never be listed before it can be loaded.
    const gone = await allowFiles(added.map((i) => i.path))
    set((s) => ({
      items: [...s.items, ...added],
      missing: new Set([...s.missing, ...gone]),
    }))
  },
  remove: (id) => set((s) => ({ items: s.items.filter((i) => i.id !== id) })),
  setFit: (id, fit) =>
    set((s) => ({
      items: s.items.map((i) => (i.id === id ? { ...i, fit } : i)),
    })),
  refreshAccess: async () => {
    const paths = get().items.map((i) => i.path)
    set({ missing: new Set(await allowFiles(paths)) })
  },
}))

// ── Persistence via tauri-plugin-store ──

let hydration: Promise<void> | null = null
const SAVE_DEBOUNCE_MS = 500

export function hydrateMediaLibrary(): Promise<void> {
  hydration ??= (async () => {
    try {
      const store: Store = await load("media-library.json", {
        autoSave: false,
        defaults: {},
      })
      const items = await store.get<MediaItem[]>("items")
      if (Array.isArray(items)) useMediaStore.setState({ items })

      let timer: ReturnType<typeof setTimeout> | null = null
      useMediaStore.subscribe((state, prev) => {
        if (state.items === prev.items) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          void store
            .set("items", useMediaStore.getState().items)
            .then(() => store.save())
            .catch(() => console.warn("[media] failed to save library"))
        }, SAVE_DEBOUNCE_MS)
      })

      await useMediaStore.getState().refreshAccess()
    } catch {
      console.warn("[media] failed to load the media library")
    }
  })()
  return hydration
}
