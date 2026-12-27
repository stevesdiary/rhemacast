import { describe, expect, it } from "vitest"
import { useQueueStore } from "./queue-store"
import type { QueueItem } from "@/types"

const item = (id: string): QueueItem => ({
  id,
  type: "media",
  media: { id, path: `/m/${id}.mp4`, name: id, kind: "video", fit: "fit" },
  reference: id,
  added_at: 0,
  source: "manual",
})

describe("reordering the schedule", () => {
  it("keeps the same item active wherever things are dragged", () => {
    const queue = useQueueStore.getState()
    queue.setItems([item("a"), item("b"), item("c")])
    queue.setActive(1)

    queue.reorderItems(2, 0)
    expect(useQueueStore.getState().activeIndex).toBe(2)

    queue.reorderItems(2, 0)
    expect(useQueueStore.getState().activeIndex).toBe(0)
  })
})
