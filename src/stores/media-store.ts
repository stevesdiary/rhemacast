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
  /** Trade places, to move a file up or down the list. */
  swap: (id: string, otherId: string) => void
  setFit: (id: string, fit: FitMode) => void
  /** Re-grant the webview access to the listed files; refreshes `missing`. */
  refreshAccess: () => Promise<void>
  /** Whether this one file is still there to load. */
  checkPath: (path: string) => Promise<boolean>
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
  swap: (id, otherId) =>
    set((s) => {
      const a = s.items.findIndex((i) => i.id === id)
      const b = s.items.findIndex((i) => i.id === otherId)
      if (a === -1 || b === -1) return s
      const items = [...s.items]
      ;[items[a], items[b]] = [items[b], items[a]]
      return { items }
    }),
  setFit: (id, fit) =>
    set((s) => ({
      items: s.items.map((i) => (i.id === id ? { ...i, fit } : i)),
    })),
  refreshAccess: async () => {
    const paths = get().items.map((i) => i.path)
    set({ missing: new Set(await allowFiles(paths)) })
  },
  checkPath: async (path) => {
    const found = (await allowFiles([path])).length === 0
    set((s) => {
      const missing = new Set(s.missing)
      if (found) missing.delete(path)
      else missing.add(path)
      return { missing }
    })
    return found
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
      const stored = await store.get<MediaItem[]>("items")
      const saved = Array.isArray(stored) ? stored : []
      // Access before listing, or thumbnails fail to load. A slow drive can
      // make this take a while, so nothing waits on it.
      const gone = await allowFiles(saved.map((i) => i.path)).catch(() => [])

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

      // After subscribing, so files added in the meantime are saved too.
      useMediaStore.setState((s) => ({
        items: [
          ...saved,
          ...s.items.filter((i) => !saved.some((k) => k.path === i.path)),
        ],
        missing: new Set([...s.missing, ...gone]),
      }))
    } catch {
      console.warn("[media] failed to load the media library")
    }
  })()
  return hydration
}
