import { useEffect, useState } from "react"
import { convertFileSrc } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { FilmIcon, MusicIcon, PlayIcon, PlusIcon, XIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { MEDIA_EXTENSIONS } from "@/lib/media-kind"
import { reconcileOutputStatus } from "@/lib/broadcast-output-control"
import { MediaTransport } from "./media-transport"
import { MAIN_OUTPUT_ID } from "@/types"
import { presentMedia, previewMedia } from "@/lib/present-media"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import type { FitMode, MediaItem, MediaKind } from "@/types"

const FILTERS: Array<{ value: MediaKind | "all"; label: string }> = [
  { value: "all", label: "All" },
  { value: "video", label: "Video" },
  { value: "audio", label: "Audio" },
  { value: "image", label: "Images" },
]

const FITS: FitMode[] = ["fit", "fill", "stretch"]

async function addFiles() {
  try {
    const picked = await open({
      multiple: true,
      filters: [
        { name: "Media", extensions: Object.values(MEDIA_EXTENSIONS).flat() },
      ],
    })
    if (picked) await useMediaStore.getState().addPaths(picked)
  } catch (error) {
    toast.error("Could not add files", { description: String(error) })
  }
}

/** Asks the OS: the stored status goes stale when the outputs dialog is closed. */
async function mainOutputOnAir(): Promise<boolean> {
  const main = useBroadcastStore.getState().outputs.find((o) => o.id === MAIN_OUTPUT_ID)
  if (!main) return false
  await reconcileOutputStatus(main)
  const status = useBroadcastStore.getState().outputStatus[MAIN_OUTPUT_ID]
  return Boolean(status?.previewOpen || status?.ndiActive)
}

/** Present after re-checking the disk, so a file removed since adding can't go live. */
async function goLive(item: MediaItem) {
  await useMediaStore.getState().refreshAccess()
  if (useMediaStore.getState().missing.has(item.path)) {
    toast.error("File not found", { description: item.path })
    return
  }
  if (item.kind !== "image" && !(await mainOutputOnAir())) {
    toast.error("Open the Main output first", {
      description: "Video and audio play through the Main output.",
    })
    return
  }
  presentMedia(item)
}

function Thumbnail({ item, missing }: { item: MediaItem; missing: boolean }) {
  const box = "flex size-12 shrink-0 items-center justify-center overflow-hidden rounded bg-black/60 text-white/60"
  if (missing || item.kind === "audio") {
    const Icon = item.kind === "audio" ? MusicIcon : FilmIcon
    return (
      <span className={box}>
        <Icon className="size-4" />
      </span>
    )
  }
  const src = convertFileSrc(item.path)
  return (
    <span className={box}>
      {item.kind === "image" ? (
        <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" />
      ) : (
        <video src={src} muted preload="metadata" className="h-full w-full object-cover" />
      )}
    </span>
  )
}

function MediaRow({ item }: { item: MediaItem }) {
  const missing = useMediaStore((s) => s.missing.has(item.path))
  const isLive = useBroadcastStore((s) => s.isLive && s.liveMedia?.id === item.id)

  const setFit = (fit: FitMode) => {
    useMediaStore.getState().setFit(item.id, fit)
    const updated = { ...item, fit }
    const { previewMedia: previewed, liveMedia } = useBroadcastStore.getState()
    // Change it in place: presenting again would restart a video.
    if (liveMedia?.id === item.id) useBroadcastStore.getState().updateLiveMedia({ fit })
    else if (previewed?.id === item.id) previewMedia(updated)
  }

  return (
    <div
      onClick={() => !missing && previewMedia(item)}
      onDoubleClick={() => void goLive(item)}
      className={cn(
        "group flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 transition-colors",
        isLive
          ? "border-emerald-500/50 bg-emerald-500/10"
          : "border-transparent hover:border-border hover:bg-muted/40"
      )}
    >
      <Thumbnail item={item} missing={missing} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs font-medium" title={item.path}>
          {item.name}
        </span>
        {missing && <span className="text-[0.6rem] text-destructive">missing</span>}
      </div>
      {item.kind !== "audio" && (
        <div className="flex shrink-0 overflow-hidden rounded-md border border-border">
          {FITS.map((fit) => (
            <button
              key={fit}
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setFit(fit)
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              className={cn(
                "px-1.5 py-0.5 text-[0.625rem] capitalize",
                item.fit === fit
                  ? "bg-primary/30 text-foreground"
                  : "text-muted-foreground hover:bg-muted/50"
              )}
            >
              {fit}
            </button>
          ))}
        </div>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        disabled={missing}
        title="Go live"
        onClick={(e) => {
          e.stopPropagation()
          void goLive(item)
        }}
      >
        <PlayIcon className="size-3" />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        title="Remove from list (the file stays on disk)"
        onClick={(e) => {
          e.stopPropagation()
          useMediaStore.getState().remove(item.id)
        }}
      >
        <XIcon className="size-3" />
      </Button>
    </div>
  )
}

export function MediaPanel({ active }: { active: boolean }) {
  const items = useMediaStore((s) => s.items)
  const [filter, setFilter] = useState<MediaKind | "all">("all")
  const shown = items.filter((i) => filter === "all" || i.kind === filter)

  // Files can move or vanish while the app runs; re-check when the tab opens.
  useEffect(() => {
    if (active) void useMediaStore.getState().refreshAccess().catch(() => {})
  }, [active])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-2 py-1.5">
        <div className="flex gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => setFilter(f.value)}
              className={cn(
                "rounded-md px-2 py-0.5 text-[0.6875rem]",
                filter === f.value
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <Button size="xs" onClick={() => void addFiles()}>
          <PlusIcon className="size-3" />
          Add files
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {shown.length === 0 ? (
          <p className="p-4 text-center text-xs text-muted-foreground">
            No media yet. Add videos, audio or images from your computer.
          </p>
        ) : (
          shown.map((item) => <MediaRow key={item.id} item={item} />)
        )}
      </div>
      <MediaTransport />
    </div>
  )
}
