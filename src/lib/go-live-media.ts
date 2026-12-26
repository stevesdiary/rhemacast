import { toast } from "sonner"
import {
  enableOutput,
  reconcileOutputStatus,
} from "@/lib/broadcast-output-control"
import { goLiveWithMedia, previewMedia } from "@/lib/present-media"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import { MAIN_OUTPUT_ID } from "@/types"
import type { MediaItem } from "@/types"

const mainOutput = () =>
  useBroadcastStore.getState().outputs.find((o) => o.id === MAIN_OUTPUT_ID)

/** Asks the OS: the stored status goes stale when the outputs dialog is closed. */
async function mainOutputOnAir(): Promise<boolean> {
  const main = mainOutput()
  if (!main) return false
  await reconcileOutputStatus(main)
  const status = useBroadcastStore.getState().outputStatus[MAIN_OUTPUT_ID]
  return Boolean(status?.previewOpen || status?.ndiActive)
}

/** Put a media item on air, saying why if it cannot be. */
export async function goLive(item: MediaItem): Promise<void> {
  try {
    const result = await goLiveWithMedia(item, mainOutputOnAir)
    if (result === "missing") {
      toast.error("File not found", { description: item.path })
    } else if (result === "no-output") {
      toast.error("The Main output is closed", {
        description: "Video and audio play through it.",
        action: {
          label: "Open and go live",
          onClick: () => void openOutputAndGoLive(item),
        },
      })
    }
  } catch (error) {
    toast.error("Could not go live", { description: String(error) })
  }
}

async function openOutputAndGoLive(item: MediaItem) {
  const main = mainOutput()
  // enableOutput reports its own failures.
  if (main && (await enableOutput(main))) await goLive(item)
}

/** Show a media item in the preview, first making sure it can be loaded. */
export async function preview(item: MediaItem): Promise<void> {
  try {
    if (await useMediaStore.getState().checkPath(item.path)) previewMedia(item)
    else toast.error("File not found", { description: item.path })
  } catch (error) {
    toast.error("Could not preview", { description: String(error) })
  }
}
