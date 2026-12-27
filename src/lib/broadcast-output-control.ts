import { toast } from "sonner"
import { info as logInfo, error as logError } from "@tauri-apps/plugin-log"
import { invoke } from "@tauri-apps/api/core"
import { emitTo } from "@tauri-apps/api/event"
import {
  availableMonitors,
  currentMonitor,
  getAllWindows,
  primaryMonitor,
  type Monitor,
} from "@tauri-apps/api/window"
import {
  placeOutput,
  readableScreenName,
  screenKey,
  screenSignature,
  type PlacedScreen,
} from "@/lib/output-screens"
import { useBroadcastStore, useSettingsStore } from "@/stores"
import type {
  BroadcastOutput,
  NdiAlphaMode,
  NdiFrameRate,
  NdiResolution,
  NdiSessionInfo,
  NdiStartRequest,
} from "@/types"
import { outputWindowLabel } from "@/types"

export const NDI_RESOLUTION_OPTIONS: Array<{
  value: NdiResolution
  label: string
}> = [
  { value: "r1080p", label: "1080p (1920×1080)" },
  { value: "r720p", label: "720p (1280×720)" },
  { value: "r4k", label: "4K (3840×2160)" },
]

export const NDI_FRAME_RATE_OPTIONS: Array<{
  value: NdiFrameRate
  label: string
}> = [
  { value: "fps24", label: "24 fps" },
  { value: "fps30", label: "30 fps" },
  { value: "fps60", label: "60 fps" },
]

export const NDI_ALPHA_OPTIONS: Array<{ value: NdiAlphaMode; label: string }> =
  [
    { value: "noneOpaque", label: "None (Opaque)" },
    { value: "straightAlpha", label: "Straight Alpha" },
    { value: "premultipliedAlpha", label: "Premultiplied Alpha" },
  ]

export function ndiFrameRateToNumber(frameRate: NdiFrameRate): number {
  switch (frameRate) {
    case "fps24":
      return 24
    case "fps30":
      return 30
    case "fps60":
      return 60
  }
}

export function ndiResolutionDimensions(resolution: NdiResolution): {
  width: number
  height: number
} {
  switch (resolution) {
    case "r720p":
      return { width: 1280, height: 720 }
    case "r4k":
      return { width: 3840, height: 2160 }
    case "r1080p":
      return { width: 1920, height: 1080 }
  }
}

/** Tell the output window whether (and how) to pump NDI frames. */
export function syncNdiConfigToOutput(
  output: BroadcastOutput,
  active: boolean
): void {
  const dims = ndiResolutionDimensions(output.ndi.resolution)
  void emitTo(outputWindowLabel(output.id), "broadcast:ndi-config", {
    active,
    fps: ndiFrameRateToNumber(output.ndi.frameRate),
    width: dims.width,
    height: dims.height,
  }).catch(() => {})
}

/**
 * A window hidden for NDI still exists — only a visible one counts as an
 * open preview.
 */
async function isPreviewWindowVisible(outputId: string): Promise<boolean> {
  try {
    const windows = await getAllWindows()
    const window = windows.find((w) => w.label === outputWindowLabel(outputId))
    return window ? await window.isVisible() : false
  } catch {
    return false
  }
}

/** Refresh the store's runtime status for one output from the OS. */
export async function reconcileOutputStatus(
  output: BroadcastOutput
): Promise<void> {
  const previewOpen = await isPreviewWindowVisible(output.id)
  let ndiActive = false
  try {
    const status = await invoke<{ active: boolean } | null>("get_ndi_status", {
      outputId: output.id,
    })
    ndiActive = status?.active ?? false
  } catch {
    // Status stays false if the command fails.
  }
  const store = useBroadcastStore.getState()
  // The output may have been removed while these queries were in flight.
  if (!store.outputs.some((o) => o.id === output.id)) return
  store.setOutputStatus(output.id, { previewOpen, ndiActive })
}

/** The connected screens, and which one the operator's window is on. */
export async function listScreens(): Promise<{
  screens: Monitor[]
  operatorIndex: number
}> {
  const screens = await availableMonitors()
  const own = (await currentMonitor()) ?? (await primaryMonitor())
  const operatorIndex = screens.findIndex(
    (s) => s.position.x === own?.position.x && s.position.y === own.position.y
  )
  return { screens, operatorIndex: Math.max(operatorIndex, 0) }
}

/** Where each display output that is on air was put. */
const placedScreens = new Map<string, PlacedScreen>()

function displaysOnAir(): Map<string, PlacedScreen> {
  const { outputStatus } = useBroadcastStore.getState()
  return new Map(
    [...placedScreens].filter(([id]) => outputStatus[id]?.previewOpen)
  )
}

/** The screen an output is on, or would open on. */
export function screenForOutput(
  output: BroadcastOutput,
  screens: Monitor[],
  operatorIndex: number
): PlacedScreen | null {
  return placeOutput(
    output,
    useBroadcastStore.getState().outputs,
    displaysOnAir(),
    screens,
    operatorIndex
  )
}

async function openOnScreen(
  output: BroadcastOutput,
  placed: PlacedScreen
): Promise<void> {
  await invoke("open_broadcast_window", {
    outputId: output.id,
    monitorIndex: placed.index,
    title: output.name,
  })
  placedScreens.set(output.id, placed)
  void logInfo(
    `[broadcast-ui] '${output.id}' on screen ${placed.index} (${placed.signature}), wanted ${output.monitorName ?? "automatic"}, problem=${placed.problem ?? "none"}`
  )
}

function warnAboutScreen(output: BroadcastOutput, placed: PlacedScreen): void {
  const id = `output-screen-${output.id}`
  const chosen = readableScreenName(output.monitorName ?? "")
  const used = readableScreenName(placed.key)
  switch (placed.problem) {
    case null:
      toast.dismiss(id)
      return
    case "no-external":
      toast.warning(`No free external screen for ${output.name}`, {
        id,
        duration: 15_000,
        description:
          "It is in a window on this screen. If a screen or mixer is connected, set your displays to Extend (Windows + P on Windows).",
      })
      return
    case "substituted":
      toast.warning(`${chosen} is not connected`, {
        id,
        duration: 15_000,
        description: `${output.name} is on ${used} instead.`,
      })
      return
    case "missing":
      toast.warning(`${chosen} is not connected`, {
        id,
        duration: 15_000,
        description: `${output.name} is in a window on this screen. Choose another screen in its settings.`,
      })
  }
}

let lastScreens: string | null = null
let following = false

/**
 * Keep outputs that are on air on the right screen as screens come and go. An
 * unplugged one moves to an ordinary window on the operator's screen, instead
 * of being dropped over the controls full screen, and goes back when its
 * screen returns.
 */
export async function followScreens(): Promise<void> {
  if (following) return
  if (displaysOnAir().size === 0) {
    lastScreens = null
    return
  }
  following = true
  try {
    const { screens, operatorIndex } = await listScreens()
    // Nothing listed is a screen change in progress; look again next time.
    if (screens.length === 0) return
    const signature = screens.map(screenSignature).join("|")
    if (signature === lastScreens) return

    for (const [id, before] of displaysOnAir()) {
      const output = useBroadcastStore
        .getState()
        .outputs.find((o) => o.id === id)
      if (!output) continue
      const placed = screenForOutput(output, screens, operatorIndex)
      if (!placed || placed.signature === before.signature) continue
      if (!(await isPreviewWindowVisible(id))) continue
      await openOnScreen(output, placed)
      warnAboutScreen(output, placed)
      if (before.problem && !placed.problem)
        toast.success(`${output.name} is on ${readableScreenName(placed.key)}`)
    }
    // Only now, so that a failed move is tried again.
    lastScreens = signature
  } catch (error) {
    void logError(`[broadcast-ui] follow screens FAILED: ${String(error)}`)
  } finally {
    following = false
  }
}

/**
 * Put an output on air: open its projector window (display) or start its NDI
 * sender (ndi). Returns whether the output actually came up. Errors surface
 * as toasts.
 */
export async function enableOutput(output: BroadcastOutput): Promise<boolean> {
  const store = useBroadcastStore.getState()
  try {
    if (output.type === "display") {
      const { screens, operatorIndex } = await listScreens()
      const placed = screenForOutput(output, screens, operatorIndex)
      if (!placed) throw new Error("No screens were found")
      await openOnScreen(output, placed)
      const opened = await isPreviewWindowVisible(output.id)
      void logInfo(
        `[broadcast-ui] open_broadcast_window '${output.id}' ok, visible=${opened}`
      )
      store.setOutputStatus(output.id, {
        previewOpen: opened,
        ndiActive: false,
      })
      if (!opened) return false
      warnAboutScreen(output, placed)
      store.syncBroadcastOutputFor(output.id)
      syncNdiConfigToOutput(output, false)
      // The window may still be booting; re-send the verse once it settles.
      setTimeout(() => {
        useBroadcastStore.getState().syncBroadcastOutputFor(output.id)
      }, 150)
      return true
    }

    await invoke("ensure_broadcast_window", {
      outputId: output.id,
      title: `${output.name} (NDI)`,
    })
    const request: NdiStartRequest = { ...output.ndi }
    const session = await invoke<NdiSessionInfo>("start_ndi", {
      outputId: output.id,
      request,
    })
    void logInfo(
      `[broadcast-ui] start_ndi '${output.id}' ok: ${session.sourceName} ${session.width}x${session.height}@${session.fps}`
    )
    store.setOutputStatus(output.id, { previewOpen: false, ndiActive: true })
    store.syncBroadcastOutputFor(output.id)
    void emitTo(outputWindowLabel(output.id), "broadcast:ndi-config", {
      active: true,
      fps: session.fps,
      width: session.width,
      height: session.height,
    }).catch(() => {})
    // The hidden window renders asynchronously; nudge it again shortly.
    setTimeout(() => {
      useBroadcastStore.getState().syncBroadcastOutputFor(output.id)
      syncNdiConfigToOutput(output, true)
    }, 300)
    return true
  } catch (error) {
    void logError(
      `[broadcast-ui] enable output '${output.id}' FAILED: ${String(error)}`
    )
    toast.error(
      output.type === "display"
        ? "Could not open display output"
        : "Could not start NDI",
      { description: String(error) }
    )
    return false
  }
}

/**
 * Take an output off air: stop its NDI sender and/or close its window.
 * Stop NDI first — close_broadcast_window only hides while NDI is active.
 */
export async function disableOutput(output: BroadcastOutput): Promise<boolean> {
  const store = useBroadcastStore.getState()
  try {
    // Always stop the sender rather than trusting outputStatus: that state is
    // in-memory and only refreshed while the dialog is open, so after a main
    // window reload it can read "inactive" while Rust still holds the session —
    // and close_broadcast_window only hides the window while NDI is live, which
    // would orphan a sender on the network. stop_ndi is a no-op when idle.
    await invoke("stop_ndi", { outputId: output.id })
    syncNdiConfigToOutput(output, false)
    await invoke("close_broadcast_window", { outputId: output.id }).catch(
      () => {}
    )
    store.setOutputStatus(output.id, { previewOpen: false, ndiActive: false })
    placedScreens.delete(output.id)
    toast.dismiss(`output-screen-${output.id}`)
    return true
  } catch (error) {
    void logError(
      `[broadcast-ui] disable output '${output.id}' FAILED: ${String(error)}`
    )
    toast.error("Could not stop output", { description: String(error) })
    return false
  }
}

/** The screens already acted on, so that only a newly connected one starts outputs. */
let knownScreens = new Set<string>()
let checking = false

/**
 * Start display outputs on external screens that have just been connected, or
 * that are there at launch. Going by new screens means an output the operator
 * switched off stays off until its screen is connected again.
 */
async function startOnNewScreens(): Promise<void> {
  if (!useSettingsStore.getState().autoStartDisplays) {
    // Forget them, so turning the setting on starts outputs straight away.
    knownScreens = new Set()
    return
  }
  const { screens, operatorIndex } = await listScreens()
  // Nothing listed is a screen change in progress, not a disconnection.
  if (screens.length === 0) return
  const before = knownScreens
  knownScreens = new Set(screens.map(screenKey))
  if (screens.every((s, i) => before.has(screenKey(s, i)))) return

  for (const { id } of useBroadcastStore.getState().outputs) {
    // Read again each time: starting one output takes a while.
    const { outputs, outputStatus } = useBroadcastStore.getState()
    const output = outputs.find((o) => o.id === id)
    if (output?.type !== "display" || outputStatus[id]?.previewOpen) continue
    const placed = screenForOutput(output, screens, operatorIndex)
    if (!placed || placed.problem || placed.index === operatorIndex) continue
    if (before.has(placed.key)) continue
    await enableOutput(output)
  }
}

/** Run regularly: react to screens being connected and disconnected. */
export async function checkScreens(): Promise<void> {
  if (checking) return
  checking = true
  try {
    await followScreens()
    await startOnNewScreens()
  } catch (error) {
    void logError(`[broadcast-ui] check screens FAILED: ${String(error)}`)
  } finally {
    checking = false
  }
}
