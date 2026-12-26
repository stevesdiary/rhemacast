import type { MediaKind } from "@/types"

/** Whether the previewed item is the one playing on the outputs right now. */
export function isPreviewOnAir(
  state: { isLive: boolean; liveMedia: { id: string } | null },
  previewed: { id: string; kind: MediaKind }
): boolean {
  return (
    previewed.kind !== "image" &&
    state.isLive &&
    state.liveMedia?.id === previewed.id
  )
}
