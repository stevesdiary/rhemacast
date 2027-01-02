import { useEffect } from "react"
import { PanelHeader } from "@/components/ui/panel-header"
import { CanvasVerse } from "@/components/ui/canvas-verse"
import { MediaView } from "@/components/ui/media-view"
import { goLive } from "@/lib/go-live-media"
import { previewedItem } from "@/lib/present-media"
import { LivePlaybackBar } from "./live-playback-bar"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"
import { useBroadcastStore, useBibleStore } from "@/stores"
import { presentVerse, toVerseRenderData } from "@/hooks/use-broadcast"
import { bibleActions } from "@/hooks/use-bible"
import { themeForSlide } from "@/lib/slide-theme"
import { MAIN_OUTPUT_ID } from "@/types"

export function LiveOutputPanel() {
  const isLive = useBroadcastStore((s) => s.isLive)
  const autoLive = useBroadcastStore((s) => s.autoLive)
  const liveVerse = useBroadcastStore((s) => s.liveVerse)
  const liveMedia = useBroadcastStore((s) => s.liveMedia)
  const mediaStatus = useBroadcastStore((s) => s.mediaStatus)
  const themes = useBroadcastStore((s) => s.themes)
  const mainOutput = useBroadcastStore((s) =>
    s.outputs.find((o) => o.id === MAIN_OUTPUT_ID)
  )
  const activeTranslationId = useBibleStore((s) => s.activeTranslationId)

  // The live output renders only what was explicitly presented — it no longer
  // follows the preview selection, so detections can't override the operator.
  const verseData = isLive ? liveVerse : null
  const activeTheme = themeForSlide(themes, mainOutput, verseData)

  // Refetch the live verse when the translation changes so the live output
  // text follows the new translation. Updates the live output only — the
  // preview keeps whatever the operator is browsing.
  useEffect(() => {
    const source = useBroadcastStore.getState().liveSourceVerse
    if (!source) return
    bibleActions
      .fetchVerse(source.book_number, source.chapter, source.verse)
      .then((v) => {
        if (!v) return
        const bible = useBibleStore.getState()
        const abbreviation =
          bible.translations.find((t) => t.id === bible.activeTranslationId)
            ?.abbreviation ?? "KJV"
        useBroadcastStore
          .getState()
          .setLiveVerse(toVerseRenderData(v, abbreviation), v)
      })
      .catch(() => {})
  }, [activeTranslationId])

  const handleGoLive = (checked: boolean) => {
    // A previewed file goes on air as the preview has it. goLive turns the
    // switch on itself, and leaves it off if the output cannot take the file.
    const previewed = checked ? previewedItem() : null
    if (previewed) {
      void goLive(previewed)
      return
    }
    useBroadcastStore.getState().setLive(checked)
    // Going live with nothing presented yet: present the current preview
    // verse so the output isn't blank.
    const { liveVerse: current, liveMedia: media } = useBroadcastStore.getState()
    if (checked && !current && !media) {
      const selected = useBibleStore.getState().selectedVerse
      if (selected) void presentVerse(selected)
    }
  }

  return (
    <div
      data-slot="live-output-panel"
      className={cn(
        "flex h-full w-full min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card",
        isLive && "shadow-[inset_0_2px_0_0_rgba(16,185,129,0.3)]"
      )}
    >
      <PanelHeader title="Live display">
        <label
          className="flex items-center gap-2"
          title="When on, detected verses are presented to the live display automatically. Turn off for manual control."
        >
          <span
            className={cn(
              "text-[0.625rem] font-medium tracking-wider uppercase transition-colors",
              autoLive ? "text-foreground" : "text-muted-foreground"
            )}
          >
            Auto
          </span>
          <Switch
            checked={autoLive}
            onCheckedChange={(checked) =>
              useBroadcastStore.getState().setAutoLive(checked)
            }
          />
        </label>
        <label className="ml-2 flex items-center gap-2">
          <span
            className={cn(
              "text-[0.625rem] font-medium tracking-wider uppercase transition-colors",
              isLive ? "text-emerald-400" : "text-muted-foreground"
            )}
          >
            {isLive ? "Live" : "Go live"}
          </span>
          <Switch
            checked={isLive}
            onCheckedChange={handleGoLive}
            className="data-[state=checked]:bg-emerald-500"
          />
        </label>
      </PanelHeader>

      <div
        className={cn(
          "flex h-full w-full min-h-0 flex-1 items-center justify-center p-2 transition-opacity",
          !isLive && "opacity-40"
        )}
      >
        {isLive && liveMedia ? (
          <MediaView
            media={liveMedia}
            follow={mediaStatus?.startToken === liveMedia.startToken ? mediaStatus : null}
            aspect={activeTheme.resolution.width / activeTheme.resolution.height}
          />
        ) : (
          <CanvasVerse theme={activeTheme} verse={verseData} className="h-full w-full" />
        )}
      </div>
      {isLive && liveMedia && liveMedia.kind !== "image" && (
        <div className="shrink-0 px-2 pb-1.5">
          <LivePlaybackBar />
        </div>
      )}
    </div>
  )
}
