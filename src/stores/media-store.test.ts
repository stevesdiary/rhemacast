import { beforeEach, describe, expect, it, vi } from "vitest"

const invokeMock = vi.fn()
const saved = new Map<string, unknown>()

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => ({
    get: async (key: string) => saved.get(key),
    set: async (key: string, value: unknown) => void saved.set(key, value),
    save: async () => {},
  })),
}))

async function freshStore() {
  return await import("./media-store")
}

describe("media store", () => {
  beforeEach(() => {
    vi.resetModules()
    saved.clear()
    invokeMock.mockReset()
    invokeMock.mockResolvedValue([])
  })

  it("adds several files at once", async () => {
    const { useMediaStore } = await freshStore()
    await useMediaStore.getState().addPaths(["/m/a.mp4", "/m/b.mp3", "/m/C.PNG"])

    const items = useMediaStore.getState().items
    expect(items.map((i) => i.kind)).toEqual(["video", "audio", "image"])
    expect(items.map((i) => i.fit)).toEqual(["fit", "fit", "fit"])
  })

  it("swaps two files to reorder the list", async () => {
    const { useMediaStore } = await freshStore()
    await useMediaStore.getState().addPaths(["/m/a.mp4", "/m/b.mp3", "/m/c.png"])
    const [a, , c] = useMediaStore.getState().items

    // Neighbours in a filtered view need not be neighbours in the list.
    useMediaStore.getState().swap(c.id, a.id)
    expect(useMediaStore.getState().items.map((i) => i.name)).toEqual(["c.png", "b.mp3", "a.mp4"])

    useMediaStore.getState().swap(a.id, "gone")
    expect(useMediaStore.getState().items.map((i) => i.name)).toEqual(["c.png", "b.mp3", "a.mp4"])
  })

  it("skips duplicates and unsupported files", async () => {
    const { useMediaStore } = await freshStore()
    await useMediaStore.getState().addPaths(["/m/a.mp4"])
    await useMediaStore.getState().addPaths(["/m/a.mp4", "/m/x.mkv", "/m/noext"])

    expect(useMediaStore.getState().items).toHaveLength(1)
  })

  it("keeps names with spaces and symbols", async () => {
    const { useMediaStore } = await freshStore()
    await useMediaStore.getState().addPaths(["/m/Sunday #1 100% é.mp4"])

    const [item] = useMediaStore.getState().items
    expect(item.name).toBe("Sunday #1 100% é.mp4")
    expect(item.path).toBe("/m/Sunday #1 100% é.mp4")
  })

  it("names a Windows path by its file name", async () => {
    const { useMediaStore } = await freshStore()
    await useMediaStore.getState().addPaths(["C:\\Media\\intro.mp4"])

    expect(useMediaStore.getState().items[0].name).toBe("intro.mp4")
  })

  it("marks missing files", async () => {
    invokeMock.mockResolvedValue(["/m/a.mp4"])
    const { useMediaStore } = await freshStore()
    await useMediaStore.getState().addPaths(["/m/a.mp4"])

    expect(useMediaStore.getState().missing.has("/m/a.mp4")).toBe(true)
  })

  it("remove drops only the list entry", async () => {
    const { useMediaStore } = await freshStore()
    await useMediaStore.getState().addPaths(["/m/a.mp4"])
    invokeMock.mockClear()

    useMediaStore.getState().remove(useMediaStore.getState().items[0].id)

    expect(useMediaStore.getState().items).toEqual([])
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it("restores the saved list and asks for access again", async () => {
    saved.set("items", [
      { id: "1", path: "/m/a.mp4", name: "a.mp4", kind: "video", fit: "fill" },
    ])
    invokeMock.mockResolvedValue(["/m/a.mp4"])
    const { useMediaStore, hydrateMediaLibrary } = await freshStore()
    await hydrateMediaLibrary()

    expect(useMediaStore.getState().items[0].fit).toBe("fill")
    expect(invokeMock).toHaveBeenCalledWith("allow_media_files", {
      paths: ["/m/a.mp4"],
    })
    expect(useMediaStore.getState().missing.has("/m/a.mp4")).toBe(true)
  })

  it("keeps files added while a slow disk check is still running", async () => {
    saved.set("items", [{ id: "1", path: "/m/a.mp4", name: "a.mp4", kind: "video", fit: "fit" }])
    let answer: (v: string[]) => void = () => {}
    invokeMock.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    const { useMediaStore, hydrateMediaLibrary } = await freshStore()
    const hydrating = hydrateMediaLibrary()
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalled())

    await useMediaStore.getState().addPaths(["/m/b.mp3"])
    answer([])
    await hydrating

    expect(useMediaStore.getState().items.map((i) => i.path)).toEqual(["/m/a.mp4", "/m/b.mp3"])
  })

  it("saves changes made after hydrating", async () => {
    vi.useFakeTimers()
    const { useMediaStore, hydrateMediaLibrary } = await freshStore()
    await hydrateMediaLibrary()
    await useMediaStore.getState().addPaths(["/m/a.mp4"])
    await vi.advanceTimersByTimeAsync(600)
    vi.useRealTimers()

    expect(saved.get("items")).toHaveLength(1)
  })
})
