import { beforeEach, describe, expect, it, vi } from "vitest"

const laptop = {
  name: "\\\\.\\DISPLAY1",
  position: { x: 0, y: 0 },
  size: { width: 1536, height: 864 },
}
const mixer = {
  name: "\\\\.\\DISPLAY2",
  position: { x: 1536, y: 0 },
  size: { width: 1920, height: 1080 },
}

const os = vi.hoisted(() => ({
  screens: [] as unknown[],
  visible: false,
  failOpen: false,
  opened: [] as number[],
  toast: {
    warning: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  },
}))

vi.mock("sonner", () => ({ toast: os.toast }))
vi.mock("@tauri-apps/plugin-log", () => ({
  info: async () => {},
  error: async () => {},
}))
vi.mock("@tauri-apps/api/event", () => ({ emitTo: async () => {} }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: { monitorIndex: number }) => {
    if (command === "open_broadcast_window") {
      if (os.failOpen) throw new Error("no window")
      os.opened.push(args.monitorIndex)
      os.visible = true
    }
    if (command === "close_broadcast_window") os.visible = false
  },
}))
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: async () => os.screens,
  currentMonitor: async () => laptop,
  primaryMonitor: async () => laptop,
  getAllWindows: async () => [
    { label: "broadcast-main", isVisible: async () => os.visible },
  ],
}))

const { enableOutput, disableOutput, followScreens } = await import(
  "./broadcast-output-control"
)
const { useBroadcastStore } = await import("@/stores")
const main = () =>
  useBroadcastStore.getState().outputs.find((o) => o.id === "main")!

describe("outputs and their screens", () => {
  beforeEach(async () => {
    os.screens = [laptop, mixer]
    os.failOpen = false
    await disableOutput(main())
    await followScreens()
    os.opened = []
    vi.clearAllMocks()
  })

  it("opens the default output on the external screen without a warning", async () => {
    expect(await enableOutput(main())).toBe(true)
    expect(os.opened).toEqual([1])
    expect(os.toast.warning).not.toHaveBeenCalled()
  })

  it("opens on the laptop and says so when there is no other screen", async () => {
    os.screens = [laptop]
    expect(await enableOutput(main())).toBe(true)
    expect(os.opened).toEqual([0])
    expect(os.toast.warning).toHaveBeenCalledOnce()
  })

  it("follows an unplugged screen and its return, once each", async () => {
    await enableOutput(main())
    await followScreens()
    expect(os.opened).toEqual([1])

    os.screens = [laptop]
    await followScreens()
    await followScreens()
    expect(os.opened).toEqual([1, 0])
    expect(os.toast.warning).toHaveBeenCalledOnce()

    os.screens = [laptop, mixer]
    await followScreens()
    await followScreens()
    expect(os.opened).toEqual([1, 0, 1])
    expect(os.toast.success).toHaveBeenCalledOnce()
  })

  it("tries a failed move again", async () => {
    await enableOutput(main())
    await followScreens()
    os.screens = [laptop]
    os.failOpen = true
    await followScreens()
    os.failOpen = false
    await followScreens()
    expect(os.opened).toEqual([1, 0])
  })

  it("does not reopen an output that was closed", async () => {
    await enableOutput(main())
    os.visible = false
    os.screens = [laptop]
    await followScreens()
    expect(os.opened).toEqual([1])
  })

  it("waits while the system lists no screens", async () => {
    await enableOutput(main())
    os.screens = []
    await followScreens()
    expect(os.opened).toEqual([1])
  })
})
