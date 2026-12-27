import { convertFileSrc, invoke } from "@tauri-apps/api/core"
import { fitRect } from "@/lib/media-fit"

/**
 * Looping background videos, one element per file per window. Unlike theme
 * pictures they are far too large to embed, so a theme keeps the file's path.
 */
const cache = new Map<string, HTMLVideoElement>()
const inFlight = new Map<string, Promise<HTMLVideoElement | null>>()

/** The element for `path`, once it has a frame to draw. */
export function themeVideo(path: string): HTMLVideoElement | null {
  return cache.get(path) ?? null
}

/** Load `path`, muted and looping. Resolves to null if it cannot be played. */
export function loadThemeVideo(path: string): Promise<HTMLVideoElement | null> {
  const ready = cache.get(path)
  if (ready) return Promise.resolve(ready)
  const pending = inFlight.get(path)
  if (pending) return pending

  const request = (async () => {
    try {
      const missing = await invoke<string[]>("allow_media_files", { paths: [path] })
      if (missing.length > 0) return null
      const video = document.createElement("video")
      // Without this the canvas is tainted and NDI cannot read it.
      video.crossOrigin = "anonymous"
      video.muted = true
      video.loop = true
      video.playsInline = true
      video.preload = "auto"
      await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve()
        video.onerror = () => reject(new Error("cannot be played"))
        video.src = convertFileSrc(path)
      })
      cache.set(path, video)
      return video
    } catch (error) {
      console.warn("[theme-video] failed to load video", error)
      return null
    } finally {
      inFlight.delete(path)
    }
  })()
  inFlight.set(path, request)
  return request
}

/** Fill `rect` with the video's current frame, or black if there is none yet. */
export function drawVideoBackground(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement | null,
  rect: { x: number; y: number; width: number; height: number }
): void {
  if (!video) {
    ctx.fillStyle = "#000"
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
    return
  }
  const frame = fitRect(
    { width: video.videoWidth, height: video.videoHeight },
    rect,
    "fill"
  )
  ctx.drawImage(video, rect.x + frame.x, rect.y + frame.y, frame.width, frame.height)
}
