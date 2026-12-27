import { beforeEach, describe, expect, it, vi } from "vitest"

const toastInfo = vi.fn()
vi.mock("sonner", () => ({ toast: { info: toastInfo, error: vi.fn() } }))
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.3.9" }))
vi.mock("@tauri-apps/api/event", () => ({ emitTo: async () => {} }))
const openUrl = vi.fn(async () => {})
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }))

const BASE = "https://github.com/stevesdiary/rhemacast/releases"
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"
const LINUX = "Mozilla/5.0 (X11; Linux x86_64)"

const release = (tag: string) => ({
  tag_name: tag,
  html_url: `${BASE}/tag/${tag}`,
  assets: ["Rhema-windows-x64-setup.exe", "Rhema-macos-arm64.dmg"].map(
    (name) => ({
      name,
      browser_download_url: `${BASE}/download/${tag}/${name}`,
    })
  ),
})
const publish = (tag: string) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => release(tag) }))
  )

describe("app updates", () => {
  beforeEach(() => {
    vi.resetModules()
    toastInfo.mockReset()
    openUrl.mockClear()
  })

  it("compares versions as numbers", async () => {
    const { isNewer } = await import("./app-updates")
    expect(isNewer("v0.3.10", "0.3.9")).toBe(true)
    expect(isNewer("1.0", "0.9.9")).toBe(true)
    expect(isNewer("v0.3.9", "0.3.9")).toBe(false)
    expect(isNewer("v0.3.9", "0.3.10")).toBe(false)
    expect(isNewer("nightly", "0.3.9")).toBe(false)
  })

  it("offers the installer for this computer", async () => {
    const { findUpdate } = await import("./app-updates")
    publish("v0.3.10")
    const url = async (agent: string) => (await findUpdate("0.3.9", agent))?.url
    expect(await url(WINDOWS)).toMatch(
      /v0\.3\.10\/Rhema-windows-x64-setup\.exe$/
    )
    expect(await url(MAC)).toMatch(/v0\.3\.10\/Rhema-macos-arm64\.dmg$/)
    expect(await url(LINUX)).toBe(`${BASE}/tag/v0.3.10`)
    expect(await findUpdate("0.3.10", MAC)).toBeNull()
    const steps = async (agent: string) =>
      (await findUpdate("0.3.9", agent))?.steps
    expect(await steps(MAC)).toContain("Open Anyway")
    expect(await steps(WINDOWS)).not.toContain("Open Anyway")
  })

  it("announces a version once, and only opens it when asked", async () => {
    const { announceUpdate } = await import("./update-notice")
    publish("v0.3.10")
    await announceUpdate()
    await announceUpdate()
    expect(toastInfo).toHaveBeenCalledTimes(1)
    expect(openUrl).not.toHaveBeenCalled()
    toastInfo.mock.lastCall?.[1].action.onClick()
    expect(openUrl).toHaveBeenCalledTimes(1)

    publish("v0.3.11")
    await announceUpdate()
    expect(toastInfo).toHaveBeenCalledTimes(2)
  })

  it("waits until off air", async () => {
    const { useBroadcastStore } = await import("@/stores/broadcast-store")
    const { announceUpdate, showWaitingUpdate } =
      await import("./update-notice")
    publish("v0.3.10")
    useBroadcastStore.setState({ isLive: true })
    await announceUpdate()
    showWaitingUpdate()
    expect(toastInfo).not.toHaveBeenCalled()
    useBroadcastStore.setState({ isLive: false })
    showWaitingUpdate()
    expect(toastInfo).toHaveBeenCalledTimes(1)
  })

  it("stays quiet when offline", async () => {
    const { announceUpdate } = await import("./update-notice")
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("offline")))
    )
    await expect(announceUpdate()).resolves.toBeUndefined()
    expect(toastInfo).not.toHaveBeenCalled()
  })
})
