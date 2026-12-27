import type { BroadcastOutput } from "@/types"

/** The parts of Tauri's Monitor that choosing a screen depends on. */
export interface Screen {
  name: string | null
  position: { x: number; y: number }
  size: { width: number; height: number }
}

/**
 * Why an output is not on the screen it was meant for:
 * - no-external: automatic, but every screen is the operator's or taken
 * - substituted: the chosen screen is gone, so the only free one is used
 * - missing: the chosen screen is gone and there is no single replacement
 */
export type ScreenProblem = "no-external" | "substituted" | "missing"

export interface ResolvedScreen {
  index: number
  problem: ScreenProblem | null
}

/** What a chosen screen is remembered by. */
export const screenKey = (screen: Screen, index: number): string =>
  screen.name ?? `Display ${index + 1}`

/** Windows names screens `\\.\DISPLAY2`. */
export const readableScreenName = (key: string): string =>
  key.replace(/^\\\\\.\\/, "")

export const screenLabel = (screen: Screen, index: number): string =>
  `${readableScreenName(screenKey(screen, index))} · ${screen.size.width}×${screen.size.height}`

/** Changes whenever a screen is added, removed, moved or resized. */
export const screenSignature = (screen: Screen, index: number): string =>
  `${screenKey(screen, index)}@${screen.position.x},${screen.position.y},${screen.size.width}x${screen.size.height}`

/**
 * Decide which screen each display output goes to. Outputs that fall back to
 * the operator's screen open there as an ordinary window, so the audience
 * picture never covers the controls.
 */
export function resolveScreens(
  outputs: BroadcastOutput[],
  screens: Screen[],
  operatorIndex: number
): Map<string, ResolvedScreen> {
  const resolved = new Map<string, ResolvedScreen>()
  if (screens.length === 0) return resolved

  const displays = outputs.filter((o) => o.type === "display")
  const taken = new Set<number>()
  const assign = (
    output: BroadcastOutput,
    index: number,
    problem: ScreenProblem | null = null
  ) => {
    resolved.set(output.id, { index, problem })
    taken.add(index)
  }
  const free = () =>
    screens.map((_, i) => i).filter((i) => i !== operatorIndex && !taken.has(i))

  // Chosen by name. The saved position tells identical screens apart.
  for (const output of displays) {
    if (!output.monitorName) continue
    const matches = screens
      .map((screen, i) => ({ key: screenKey(screen, i), i }))
      .filter(({ key }) => key === output.monitorName)
      .map(({ i }) => i)
    if (matches.length === 0) continue
    assign(
      output,
      matches.includes(output.monitorIndex) ? output.monitorIndex : matches[0]
    )
  }

  // Automatic, but an external screen was picked before names were saved.
  for (const output of displays) {
    if (output.monitorName || output.monitorIndex === 0) continue
    if (free().includes(output.monitorIndex)) assign(output, output.monitorIndex)
  }

  for (const output of displays) {
    if (resolved.has(output.id)) continue
    const candidates = free()
    if (!output.monitorName) {
      if (candidates.length > 0) assign(output, candidates[0])
      else assign(output, operatorIndex, "no-external")
    } else if (candidates.length === 1) {
      assign(output, candidates[0], "substituted")
    } else {
      assign(output, operatorIndex, "missing")
    }
  }
  return resolved
}

/** Where an output that is on air was put. */
export interface PlacedScreen extends ResolvedScreen {
  key: string
  signature: string
}

/**
 * Decide the screen for one output, given the others that are on air. Those
 * keep the screen they are on. Outputs that are off reserve theirs only while
 * that leaves this one somewhere to go.
 */
export function placeOutput(
  output: BroadcastOutput,
  outputs: BroadcastOutput[],
  onAir: ReadonlyMap<string, PlacedScreen>,
  screens: Screen[],
  operatorIndex: number
): PlacedScreen | null {
  const pin = (o: BroadcastOutput): BroadcastOutput => {
    const placed = onAir.get(o.id)
    if (!placed) return o
    // An output must not jump because another screen was plugged in. It only
    // moves to return to its chosen screen, or off the operator's.
    const settled = o.monitorName
      ? placed.problem === "substituted" &&
        !screens.some((s, i) => screenKey(s, i) === o.monitorName)
      : placed.problem === null
    if (!settled) return o
    let index = screens.findIndex(
      (s, i) => screenSignature(s, i) === placed.signature
    )
    if (index < 0)
      index = screens.findIndex((s, i) => screenKey(s, i) === placed.key)
    return index < 0
      ? o
      : { ...o, monitorIndex: index, monitorName: placed.key }
  }
  const others = outputs.filter((o) => o.id !== output.id)
  const pick = (competing: BroadcastOutput[]) =>
    resolveScreens(
      // List order decides between automatic outputs, so keep it.
      outputs.some((o) => o.id === output.id)
        ? outputs
            .filter((o) => o.id === output.id || competing.includes(o))
            .map((o) => pin(o.id === output.id ? output : o))
        : [...competing.map(pin), pin(output)],
      screens,
      operatorIndex
    ).get(output.id)

  let result = pick(others)
  if (result?.problem) {
    const retry = pick(others.filter((o) => onAir.has(o.id)))
    if (retry && retry.index !== operatorIndex) result = retry
  }
  if (!result) return null
  const screen = screens[result.index]
  return {
    ...result,
    key: screenKey(screen, result.index),
    signature: screenSignature(screen, result.index),
  }
}
