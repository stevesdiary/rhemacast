import { useEffect } from "react"
import { announceUpdate, showWaitingUpdate } from "@/lib/update-notice"
import { useBroadcastStore } from "@/stores"

const FIRST_CHECK_MS = 5_000
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000

/** Check for updates after launch and every few hours. Notices wait for off air. */
export function useUpdateCheck(): void {
  useEffect(() => {
    const first = setTimeout(() => void announceUpdate(), FIRST_CHECK_MS)
    const repeat = setInterval(() => void announceUpdate(), CHECK_EVERY_MS)
    const offAir = useBroadcastStore.subscribe((state, before) => {
      if (before.isLive && !state.isLive) showWaitingUpdate()
    })
    return () => {
      offAir()
      clearTimeout(first)
      clearInterval(repeat)
    }
  }, [])
}
