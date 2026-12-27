import type { ReactNode } from "react"
import { DragDropProvider } from "@dnd-kit/react"
import { isSortable } from "@dnd-kit/react/sortable"
import { GripVerticalIcon } from "lucide-react"

/** A list whose rows are dragged into order. Rows call `useSortable`. */
export function SortableList({
  onMove,
  children,
}: {
  onMove: (from: number, to: number) => void
  children: ReactNode
}) {
  return (
    <DragDropProvider
      onDragEnd={(event) => {
        const { source } = event.operation
        if (event.canceled || !isSortable(source)) return
        const { initialIndex, index } = source
        if (initialIndex !== index) onMove(initialIndex, index)
      }}
    >
      {children}
    </DragDropProvider>
  )
}

/** The grip a row is dragged by; the rest of the row stays clickable. */
export function DragHandle({
  handleRef,
  label,
}: {
  handleRef: (element: Element | null) => void
  label: string
}) {
  return (
    <button
      ref={handleRef}
      type="button"
      data-drag-handle
      aria-label={`Reorder ${label}`}
      title="Drag to reorder"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="shrink-0 cursor-grab touch-none text-muted-foreground/50 hover:text-foreground active:cursor-grabbing"
    >
      <GripVerticalIcon className="size-3.5" />
    </button>
  )
}
