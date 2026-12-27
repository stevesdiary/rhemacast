import { useEffect, useState } from "react"
import { convertFileSrc } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FilmIcon,
  ListPlusIcon,
  MusicIcon,
  PlayIcon,
  PlusIcon,
  XIcon,
} from "lucide-react"
import { toast } from "sonner"
import { useSortable } from "@dnd-kit/react/sortable"
import { Button } from "@/components/ui/button"
import { DragHandle, SortableList } from "@/components/ui/sortable-list"
import { cn } from "@/lib/utils"
import { MEDIA_EXTENSIONS } from "@/lib/media-kind"
import { goLive } from "@/lib/go-live-media"
import { MediaTransport } from "./media-transport"
import { previewMedia } from "@/lib/present-media"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import { useSlideshowStore } from "@/stores/slideshow-store"
import { useQueueStore } from "@/stores/queue-store"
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

function addToSchedule(item: MediaItem) {
  useQueueStore.getState().addItem({
    id: crypto.randomUUID(),
    type: "media",
    media: item,
    reference: item.name,
    added_at: Date.now(),
    source: "manual",
  })
  toast.success("Added to schedule", { description: item.name })
}

function Thumbnail({ item, missing }: { item: MediaItem; missing: boolean }) {
  const box =
    "flex size-12 shrink-0 items-center justify-center overflow-hidden rounded bg-black/60 text-white/60"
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
        <img
          src={src}
          alt=""
          loading="lazy"
          className="h-full w-full object-cover"
        />
      ) : (
        <video
          src={src}
          muted
          preload="metadata"
          className="h-full w-full object-cover"
        />
      )}
    </span>
  )
}

function MediaRow({
  item,
  selected,
  onSelect,
  index,
}: {
  /** Position among the files shown. */
  index: number
  item: MediaItem
  selected: boolean
  onSelect: (selected: boolean) => void
}) {
  const { ref, handleRef } = useSortable({ id: item.id, index })
  const missing = useMediaStore((s) => s.missing.has(item.path))
  const isLive = useBroadcastStore(
    (s) => s.isLive && s.liveMedia?.id === item.id
  )

  const setFit = (fit: FitMode) => {
    useMediaStore.getState().setFit(item.id, fit)
    const updated = { ...item, fit }
    const { previewMedia: previewed, liveMedia } = useBroadcastStore.getState()
    // Change it in place: presenting again would restart a video.
    if (liveMedia?.id === item.id)
      useBroadcastStore.getState().updateLiveMedia({ fit })
    else if (previewed?.id === item.id) previewMedia(updated)
  }

  return (
    <div
      ref={ref}
      onClick={() => !missing && previewMedia(item)}
      onDoubleClick={() => void goLive(item)}
      className={cn(
        "group flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 transition-colors",
        isLive
          ? "border-emerald-500/50 bg-emerald-500/10"
          : "border-transparent hover:border-border hover:bg-muted/40"
      )}
    >
      <DragHandle handleRef={handleRef} label={item.name} />
      {item.kind === "image" && (
        <input
          type="checkbox"
          aria-label={`Include ${item.name} in slideshow`}
          checked={selected}
          disabled={missing}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onChange={(e) => onSelect(e.target.checked)}
        />
      )}
      <Thumbnail item={item} missing={missing} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs font-medium" title={item.path}>
          {item.name}
        </span>
        {missing && (
          <span className="text-[0.6rem] text-destructive">missing</span>
        )}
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
        title="Add to schedule"
        onClick={(e) => {
          e.stopPropagation()
          addToSchedule(item)
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <ListPlusIcon className="size-3" />
      </Button>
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

function SlideshowBar({ slides }: { slides: MediaItem[] }) {
  const { active, index, items } = useSlideshowStore()
  const [seconds, setSeconds] = useState(8)
  const [loop, setLoop] = useState(true)
  if (!active && slides.length === 0) return null
  const store = useSlideshowStore.getState()

  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-border px-2 py-1.5 text-[0.6875rem]">
      {active ? (
        <>
          <span className="tabular-nums">
            Slide {index + 1} / {items.length}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            title="Previous slide"
            onClick={store.prev}
          >
            <ChevronLeftIcon className="size-3" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            title="Next slide"
            onClick={store.next}
          >
            <ChevronRightIcon className="size-3" />
          </Button>
          <Button size="xs" variant="ghost" onClick={store.stop}>
            Stop slideshow
          </Button>
        </>
      ) : (
        <>
          <span>{slides.length} selected</span>
          <label className="flex items-center gap-1">
            <input
              type="number"
              min={1}
              value={seconds}
              onChange={(e) => setSeconds(Number(e.target.value))}
              className="w-12 rounded border border-border bg-background px-1"
            />
            sec
          </label>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={loop}
              onChange={(e) => setLoop(e.target.checked)}
            />
            Loop
          </label>
          <Button
            size="xs"
            onClick={() => void store.startChecked(slides, seconds, loop)}
          >
            Start slideshow
          </Button>
        </>
      )}
    </div>
  )
}

export function MediaPanel({ active }: { active: boolean }) {
  const items = useMediaStore((s) => s.items)
  const [filter, setFilter] = useState<MediaKind | "all">("all")
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const shown = items.filter((i) => filter === "all" || i.kind === filter)

  // Files can move or vanish while the app runs; re-check when the tab opens.
  useEffect(() => {
    if (active)
      void useMediaStore
        .getState()
        .refreshAccess()
        .catch(() => {})
  }, [active])

  const toggle = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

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
          <SortableList
            onMove={(from, to) =>
              useMediaStore.getState().move(shown[from].id, shown[to].id)
            }
          >
            {shown.map((item, index) => (
              <MediaRow
                key={item.id}
                index={index}
                item={item}
                selected={selected.has(item.id)}
                onSelect={(on) => toggle(item.id, on)}
              />
            ))}
          </SortableList>
        )}
      </div>
      <SlideshowBar slides={items.filter((i) => selected.has(i.id))} />
      <MediaTransport />
    </div>
  )
}
