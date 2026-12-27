import { getVersion } from "@tauri-apps/api/app"
import { openUrl } from "@tauri-apps/plugin-opener"
import { toast } from "sonner"
import { findUpdate, type AppUpdate } from "@/lib/app-updates"
import { useBroadcastStore } from "@/stores/broadcast-store"

const NOTICE_ID = "app-update"

/** The version last announced, so that closing the notice is respected. */
let announced: string | null = null
/** Found during a service, to be announced once it is off air. */
let waiting: AppUpdate | null = null

/** Open the download in the browser. Installing it is up to the operator. */
export async function downloadUpdate(update: AppUpdate): Promise<void> {
  try {
    await openUrl(update.url)
  } catch (error) {
    toast.error("Could not open the download", { description: String(error) })
  }
}

/** Show the notice for an update that was found, unless something is live. */
export function showWaitingUpdate(): void {
  const update = waiting
  if (!update || useBroadcastStore.getState().isLive) return
  waiting = null
  announced = update.version
  toast.info(`Rhema Pro ${update.version} is available`, {
    id: NOTICE_ID,
    duration: Infinity,
    closeButton: true,
    description: "Download it, close Rhema Pro, then run the installer.",
    action: {
      label: "Download",
      onClick: () => void downloadUpdate(update),
    },
  })
}

/** Look for a published update, and announce each version once. */
export async function announceUpdate(): Promise<void> {
  try {
    const update = await findUpdate(await getVersion())
    if (!update || update.version === announced) return
    waiting = update
    showWaitingUpdate()
  } catch {
    // Offline, or GitHub is unavailable. The next check tries again.
  }
}
