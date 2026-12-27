import { toast } from "sonner"
import type { MediaStatus } from "@/types"
import { useEffect } from "react"
import { MAIN_OUTPUT_ID } from "@/types"
import { listen } from "@tauri-apps/api/event"
import { checkScreens } from "@/lib/broadcast-output-control"
import { useBroadcastStore } from "@/stores"

const SCREEN_CHECK_MS = 2000

interface OutputReadyPayload {
  outputId?: string
}

/**
 * Re-sync an output window whenever it reports ready — on first load and after
 * any reload. Mounted app-wide rather than in the broadcast dialog, so a
 * projector that reloads while the dialog is closed still gets its content.
 */
export function useBroadcastOutputs(): void {
  useEffect(() => {
    let reportedError: string | null = null
    const unlistenStatus = listen<MediaStatus>("broadcast:media-status", (event) => {
      const { error, startToken } = event.payload
      useBroadcastStore.getState().setMediaStatus(event.payload)
      // The element repeats itself; say it once per presentation.
      const key = error ? `${startToken}:${error}` : null
      if (key && key !== reportedError) {
        reportedError = key
        toast.error("Playback failed", { description: error })
      }
    })

    // Closed from its title bar, or switched off: video and audio have nowhere
    // to play, so they go off air and carry on in the preview.
    const unlistenClosed = listen<string>("broadcast:output-closed", (event) => {
      const store = useBroadcastStore.getState()
      store.setOutputStatus(event.payload, { previewOpen: false, ndiActive: false })
      const { isLive, liveMedia } = store
      if (event.payload === MAIN_OUTPUT_ID && isLive && liveMedia && liveMedia.kind !== "image") {
        store.setLive(false)
      }
    })

    const timeouts: Array<ReturnType<typeof setTimeout>> = []

    const unlistenPromise = listen<OutputReadyPayload>(
      "broadcast:output-ready",
      (event) => {
        const store = useBroadcastStore.getState()
        const outputId = event.payload?.outputId
        const outputs = outputId
          ? store.outputs.filter((o) => o.id === outputId)
          : store.outputs

        for (const output of outputs) {
          store.syncBroadcastOutputFor(output.id)
          // Deliberately no ndi-config emit here: the output window queries
          // get_ndi_status itself on mount, which is authoritative. Echoing this
          // side's outputStatus would land later and could stop the frame pump of
          // a sender that is actually live.
          // The window reports ready before its first paint settles.
          timeouts.push(
            setTimeout(() => {
              useBroadcastStore.getState().syncBroadcastOutputFor(output.id)
            }, 150)
          )
        }
      }
    )

    void checkScreens()
    const screenCheck = setInterval(() => void checkScreens(), SCREEN_CHECK_MS)

    return () => {
      clearInterval(screenCheck)
      for (const id of timeouts) clearTimeout(id)
      void unlistenPromise.then((unlisten) => unlisten())
      void unlistenStatus.then((unlisten) => unlisten())
      void unlistenClosed.then((unlisten) => unlisten())
    }
  }, [])
}
