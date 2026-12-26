import type { MediaCommand, MediaPayload, MediaStatus } from "@/types/media"

interface MediaPlayerOptions {
  /** Only one window may make sound, or the room hears an echo. */
  audible: boolean
  createElement: (kind: "video" | "audio") => HTMLMediaElement
  onFrame: (el: HTMLVideoElement) => void
  onStatus: (status: MediaStatus) => void
}

/** Owns the one playing video or audio element of an output window. */
export function createMediaPlayer(options: MediaPlayerOptions) {
  let current: { el: HTMLMediaElement; media: MediaPayload } | null = null

  const release = () => {
    if (!current) return
    const { el } = current
    current = null // before touching src, so its events are ignored
    el.pause()
    el.removeAttribute("src")
    el.load()
  }

  const start = (media: MediaPayload) => {
    const el = options.createElement(media.kind === "audio" ? "audio" : "video")
    current = { el, media }
    const live = () => current?.el === el

    const report = (error: string | null = null) => {
      if (!live()) return
      options.onStatus({
        id: media.id,
        startToken: media.startToken,
        playing: !error && !el.paused && !el.ended,
        ended: el.ended,
        time: el.currentTime,
        duration: Number.isFinite(el.duration) ? el.duration : 0,
        error,
      })
    }
    const fail = () =>
      report(`"${media.name}" cannot be played (code ${el.error?.code ?? "?"})`)
    const frame = () => {
      if (live() && media.kind === "video") options.onFrame(el as HTMLVideoElement)
    }

    for (const type of ["timeupdate", "play", "pause", "ended", "durationchange"]) {
      el.addEventListener(type, () => report())
    }
    el.addEventListener("error", fail)
    el.addEventListener("loadeddata", frame)
    el.addEventListener("seeked", frame)

    // Without this the canvas is tainted and NDI cannot read it.
    el.crossOrigin = "anonymous"
    el.loop = media.loop
    el.volume = media.volume
    el.muted = !options.audible
    el.src = media.url
    if (media.startAt > 0) el.currentTime = media.startAt
    if (!media.paused) void el.play().catch(() => report("Playback was blocked"))

    // Frame callbacks keep firing in a hidden window; timers and rAF do not.
    const video = el as HTMLVideoElement
    if (media.kind === "video" && video.requestVideoFrameCallback) {
      const tick = () => {
        if (!live()) return
        frame()
        video.requestVideoFrameCallback(tick)
      }
      video.requestVideoFrameCallback(tick)
    }
  }

  return {
    load(media: MediaPayload | null) {
      if (!media || media.kind === "image") return release()
      if (current?.media.startToken === media.startToken) {
        current.el.loop = media.loop
        current.el.volume = media.volume
        current.media = media
        return
      }
      release()
      start(media)
    },
    command(command: MediaCommand) {
      if (!current) return
      const { el } = current
      if (command.type === "play") void el.play().catch(() => {})
      else if (command.type === "pause") el.pause()
      else el.currentTime = command.time
    },
    dispose: release,
  }
}
