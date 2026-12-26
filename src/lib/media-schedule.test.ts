import { beforeEach, describe, expect, it, vi } from "vitest"

const { goLive, preview } = vi.hoisted(() => ({ goLive: vi.fn(), preview: vi.fn() }))
vi.mock("@/lib/go-live-media", () => ({ goLive, preview }))

import { dispatchQueueItem } from "@/lib/remote-actions"
import { useQueueStore } from "@/stores/queue-store"
import type { MediaItem } from "@/types"

const media: MediaItem = {
  id: "m",
  path: "/m/a.mp4",
  name: "a.mp4",
  kind: "video",
  fit: "fit",
}

describe("media in the schedule", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useQueueStore
      .getState()
      .setItems([
        {
          id: "q",
          type: "media",
          media,
          reference: media.name,
          added_at: 0,
          source: "manual",
        },
      ])
  })

  it("previews a selected media item without going live", async () => {
    await dispatchQueueItem(0)
    expect(preview).toHaveBeenCalledWith(media)
    expect(goLive).not.toHaveBeenCalled()
  })

  it("goes live when presented", async () => {
    await dispatchQueueItem(0, { forceLive: true })
    expect(goLive).toHaveBeenCalledWith(media)
  })
})
