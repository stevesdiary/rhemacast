import type { FitMode } from "@/types"

interface Size {
  width: number
  height: number
}

/** Where to draw a `src`-sized picture on a `dst`-sized screen. */
export function fitRect(src: Size, dst: Size, mode: FitMode) {
  if (!src.width || !src.height) return { x: 0, y: 0, width: 0, height: 0 }
  if (mode === "stretch") {
    return { x: 0, y: 0, width: dst.width, height: dst.height }
  }
  const pick = mode === "fit" ? Math.min : Math.max
  const scale = pick(dst.width / src.width, dst.height / src.height)
  const width = Math.round(src.width * scale)
  const height = Math.round(src.height * scale)
  return {
    x: Math.round((dst.width - width) / 2),
    y: Math.round((dst.height - height) / 2),
    width,
    height,
  }
}
