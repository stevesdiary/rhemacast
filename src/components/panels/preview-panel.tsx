import { useEffect } from "react"
import { PanelHeader } from "@/components/ui/panel-header"
import { CanvasVerse } from "@/components/ui/canvas-verse"
import { PreviewMedia } from "./preview-media"
import { useBibleStore, useBroadcastStore } from "@/stores"
import { bibleActions } from "@/hooks/use-bible"
import { toVerseRenderData } from "@/hooks/use-broadcast"
import { themeForSlide } from "@/lib/slide-theme"
import { MAIN_OUTPUT_ID } from "@/types"

export function PreviewPanel() {
  const selectedVerse = useBibleStore((s) => s.selectedVerse)
  const translations = useBibleStore((s) => s.translations)
  const activeTranslationId = useBibleStore((s) => s.activeTranslationId)

  // When translation changes, re-fetch the selected verse in the new translation
  useEffect(() => {
    const verse = useBibleStore.getState().selectedVerse
    if (
      verse &&
      verse.book_number > 0 &&
      verse.chapter > 0 &&
      verse.verse > 0
    ) {
      bibleActions
        .fetchVerse(verse.book_number, verse.chapter, verse.verse)
        .then((v) => {
          if (v) bibleActions.selectVerse(v)
        })
        .catch(() => {})
    }
  }, [activeTranslationId])
  // Picking another verse replaces previewed media.
  useEffect(
    () =>
      useBibleStore.subscribe((state, prev) => {
        if (state.selectedVerse !== prev.selectedVerse) {
          useBroadcastStore.getState().setPreviewMedia(null)
        }
      }),
    []
  )
  const previewMedia = useBroadcastStore((s) => s.previewMedia)
  const themes = useBroadcastStore((s) => s.themes)
  const mainOutput = useBroadcastStore((s) =>
    s.outputs.find((o) => o.id === MAIN_OUTPUT_ID)
  )
  const previewVerse = useBroadcastStore((s) => s.previewVerse)

  const translation =
    translations.find((t) => t.id === activeTranslationId)?.abbreviation ??
    "KJV"

  const verseData =
    previewVerse ??
    (selectedVerse ? toVerseRenderData(selectedVerse, translation) : null)
  const activeTheme = themeForSlide(themes, mainOutput, verseData)

  return (
    <div
      data-slot="preview-panel"
      className="flex h-full w-full min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card"
    >
      <PanelHeader title="Program preview" />
      <div className="flex h-full w-full min-h-0 flex-1 items-center justify-center p-2">
        {previewMedia ? (
          <PreviewMedia
            key={previewMedia.id}
            media={previewMedia}
            aspect={activeTheme.resolution.width / activeTheme.resolution.height}
          />
        ) : (
          <CanvasVerse theme={activeTheme} verse={verseData} className="h-full w-full" />
        )}
      </div>
    </div>
  )
}
