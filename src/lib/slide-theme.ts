import type { BroadcastOutput, BroadcastTheme, VerseRenderData } from "@/types"

/**
 * The theme an output shows a slide in: its song theme for lyrics, when it has
 * one, and its own theme for everything else.
 */
export function themeForSlide(
  themes: BroadcastTheme[],
  output: Pick<BroadcastOutput, "themeId" | "songThemeId"> | undefined,
  slide: VerseRenderData | null
): BroadcastTheme {
  const find = (id: string | undefined) => themes.find((t) => t.id === id)
  const songTheme = slide?.kind === "song" ? find(output?.songThemeId) : null
  return songTheme ?? find(output?.themeId) ?? themes[0]
}
