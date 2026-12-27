import { createRoot } from "react-dom/client"
import { useRef, useEffect, useCallback } from "react"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow"
import { onThemeFontsLoaded, renderVerse } from "@/lib/verse-renderer"
import { preloadThemeImages, themeImageCache } from "@/lib/theme-image-cache"
import { normalizeTheme } from "@/lib/theme-migrations"
import "./broadcast-fonts.css"
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import type { MediaPayload } from "@/types/media"
import { fitRect } from "@/lib/media-fit"
import { createMediaPlayer } from "@/lib/media-player"
import { drawVideoBackground, loadThemeVideo, themeVideo } from "@/lib/theme-video"
import { createFrameThrottle } from "@/lib/frame-throttle"
import type { MediaCommand } from "@/types/media"
import type { NdiConfigEventPayload } from "@/types"

/** Read output ID from URL query param (?output=main or ?output=alt). Defaults to "main". */
const OUTPUT_ID =
  new URLSearchParams(window.location.search).get("output") ?? "main"

interface BroadcastPayload {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  media?: MediaPayload | null
}

function BroadcastCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const latestData = useRef<BroadcastPayload | null>(null)
  const ndiConfigRef = useRef<NdiConfigEventPayload>({
    active: false,
    fps: 24,
    width: 1920,
    height: 1080,
  })
  const ndiCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const lastPushRef = useRef(0)
  const pushingRef = useRef(false)
  const pushNdiBurstRef = useRef<(() => void) | null>(null)
  const pushNdiFrameRef = useRef<(() => Promise<void>) | null>(null)
  // Only the current picture is kept: photos are large once decoded.
  const imageRef = useRef<HTMLImageElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const textLayerRef = useRef<HTMLCanvasElement | null>(null)
  const textLayerDataRef = useRef<BroadcastPayload | null>(null)
  const playerRef = useRef<ReturnType<typeof createMediaPlayer> | null>(null)

  const logDebug = useCallback((message: string, meta?: unknown) => {
    if (!import.meta.env.DEV) return
    if (meta === undefined) {
      console.debug(`[broadcast-output] ${message}`)
      return
    }
    console.debug(`[broadcast-output] ${message}`, meta)
  }, [])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    const data = latestData.current
    if (!data) {
      // Black screen when no data
      ctx.fillStyle = "#000"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      return
    }

    const { theme, verse, media } = data
    const { width, height } = theme.resolution
    if (media) {
      // Resizing reallocates the buffer: too costly to repeat per video frame.
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      ctx.fillStyle = "#000"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      const img = imageRef.current
      if (media.kind === "image" && img?.src === media.url && img.complete) {
        const size = { width: img.naturalWidth, height: img.naturalHeight }
        const rect = fitRect(size, canvas, media.fit)
        ctx.drawImage(img, rect.x, rect.y, rect.width, rect.height)
      }
      const video = videoRef.current
      if (media.kind === "video" && video && video.readyState >= 2) {
        const size = { width: video.videoWidth, height: video.videoHeight }
        const rect = fitRect(size, canvas, media.fit)
        ctx.drawImage(video, rect.x, rect.y, rect.width, rect.height)
      }
      return
    }
    // A video background is repainted every frame: draw the text once onto a
    // clear layer and lay it over each one, not laying the text out again.
    const loop = theme.background.type === "video" ? theme.background.video : null
    let target = ctx
    if (loop) {
      const layer = (textLayerRef.current ??= document.createElement("canvas"))
      if (textLayerDataRef.current !== data) {
        layer.width = width
        layer.height = height
      }
      target = layer.getContext("2d") ?? ctx
    }
    // Setting the size also clears it, which transparent themes rely on.
    if (canvas.width !== width || canvas.height !== height || !loop) {
      canvas.width = width
      canvas.height = height
    }
    const paint = () =>
      renderVerse(
        target,
        loop
          ? { ...theme, background: { ...theme.background, type: "transparent" as const } }
          : theme,
        verse,
        { scale: 1, imageCache: themeImageCache() }
      )
    let result: unknown = true
    if (!loop || textLayerDataRef.current !== data) {
      result = paint()
      textLayerDataRef.current = loop && result ? data : null
    }
    if (loop && textLayerRef.current) {
      drawVideoBackground(ctx, themeVideo(loop.path), { x: 0, y: 0, width, height })
      ctx.drawImage(textLayerRef.current, 0, 0)
    }
    if (!result) {
      ctx.fillStyle = "#000"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      logDebug("renderVerse returned null; drew fallback frame")
    }
  }, [logDebug])

  // Redraw once a theme's images land. The burst matters: without it NDI
  // receivers keep the flat fallback frame until the 2s keepalive fires.
  const preloadThemeAssets = useCallback(
    (theme: BroadcastTheme) => {
      preloadThemeImages(theme, () => {
        logDebug("Theme images loaded")
        textLayerDataRef.current = null
        draw()
        pushNdiBurstRef.current?.()
      })
    },
    [draw, logDebug]
  )

  // Runs a theme's background video while it is what the output shows.
  const loopRef = useRef<HTMLVideoElement | null>(null)
  const runBackgroundVideo = useCallback(
    (data: BroadcastPayload) => {
      const path =
        !data.media && data.theme.background.type === "video"
          ? data.theme.background.video?.path
          : undefined
      void (path ? loadThemeVideo(path) : Promise.resolve(null)).then((video) => {
        if (latestData.current !== data) return // newer content won
        // Before the early return: a new speed arrives for a loop already running.
        if (video) video.playbackRate = data.theme.background.video?.speed ?? 1
        if (loopRef.current === video) return
        loopRef.current?.pause()
        loopRef.current = video
        if (!video) return
        const due = createFrameThrottle()
        const tick = () => {
          if (loopRef.current !== video) return
          draw()
          const { active, fps } = ndiConfigRef.current
          if (active && due(performance.now(), fps)) void pushNdiFrameRef.current?.()
          video.requestVideoFrameCallback(tick)
        }
        video.requestVideoFrameCallback(tick)
        void video.play().catch(() => console.warn("[broadcast-output] loop blocked"))
      })
    },
    [draw]
  )

  const loadImage = useCallback(
    (media: MediaPayload) => {
      if (imageRef.current?.src === media.url) return
      const img = new Image()
      // Without this the canvas is tainted and NDI cannot read it.
      img.crossOrigin = "anonymous"
      img.onload = () => {
        if (imageRef.current !== img) return // a newer picture won
        draw()
        pushNdiBurstRef.current?.()
      }
      img.onerror = () => {
        if (imageRef.current !== img) return
        imageRef.current = null // so presenting it again retries
        console.warn("[broadcast-output] image failed to load")
        if (OUTPUT_ID !== "main") return
        void getCurrentWebviewWindow()
          .emitTo("main", "broadcast:media-status", {
            id: media.id,
            startToken: media.startToken,
            playing: false,
            ended: false,
            time: 0,
            duration: 0,
            error: `"${media.name}" cannot be shown`,
          })
          .catch(() => {})
      }
      img.src = media.url
      imageRef.current = img
    },
    [draw]
  )

  const pushNdiFrame = useCallback(async () => {
    if (!ndiConfigRef.current.active) return
    if (pushingRef.current) return // back-pressure: skip if already pushing
    pushingRef.current = true

    try {
      const canvas = canvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext("2d")
      if (!ctx) return

      const targetWidth = ndiConfigRef.current.width
      const targetHeight = ndiConfigRef.current.height

      let sourceCtx = ctx
      let sourceWidth = canvas.width
      let sourceHeight = canvas.height

      if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
        const ndiCanvas =
          ndiCanvasRef.current ?? document.createElement("canvas")
        ndiCanvas.width = targetWidth
        ndiCanvas.height = targetHeight
        const ndiCtx = ndiCanvas.getContext("2d")
        if (!ndiCtx) return
        ndiCtx.drawImage(canvas, 0, 0, targetWidth, targetHeight)
        ndiCanvasRef.current = ndiCanvas
        sourceCtx = ndiCtx
        sourceWidth = targetWidth
        sourceHeight = targetHeight
      }

      const imageData = sourceCtx.getImageData(0, 0, sourceWidth, sourceHeight)
      // Raw bytes, not JSON: video needs tens of frames a second.
      await invoke("push_ndi_frame", new Uint8Array(imageData.data.buffer), {
        headers: {
          "x-output-id": OUTPUT_ID,
          "x-width": String(sourceWidth),
          "x-height": String(sourceHeight),
        },
      })
      lastPushRef.current = Date.now()
    } catch (error) {
      console.warn("[broadcast-output] push_ndi_frame failed", error)
    } finally {
      pushingRef.current = false
    }
  }, [])

  /** Push a burst of 3 frames after content changes (NDI receivers need a few frames to sync) */
  const pushNdiBurst = useCallback(() => {
    void pushNdiFrame()
    setTimeout(() => void pushNdiFrame(), 150)
    setTimeout(() => void pushNdiFrame(), 300)
  }, [pushNdiFrame])

  // Image loads finish after the burst that followed their theme update, and
  // the preload callback is defined above this — go through a ref so it can
  // re-burst without a definition cycle.
  useEffect(() => {
    pushNdiBurstRef.current = pushNdiBurst
  }, [pushNdiBurst])

  useEffect(() => {
    pushNdiFrameRef.current = pushNdiFrame
  }, [pushNdiFrame])

  useEffect(() => {
    const due = createFrameThrottle()
    const player = createMediaPlayer({
      audible: OUTPUT_ID === "main",
      createElement: (kind) => {
        const el = document.createElement(kind)
        if (el instanceof HTMLVideoElement) el.playsInline = true
        videoRef.current = el instanceof HTMLVideoElement ? el : null
        return el
      },
      onFrame: () => {
        draw()
        const { active, fps } = ndiConfigRef.current
        if (active && due(performance.now(), fps)) void pushNdiFrame()
      },
      onStatus: (status) => {
        if (OUTPUT_ID !== "main") return
        void getCurrentWebviewWindow()
          .emitTo("main", "broadcast:media-status", status)
          .catch(() => {})
      },
    })
    playerRef.current = player
    const unlisten = getCurrentWebviewWindow().listen<MediaCommand>(
      "broadcast:media-control",
      (event) => player.command(event.payload)
    )
    return () => {
      player.dispose()
      playerRef.current = null
      void unlisten.then((fn) => fn())
    }
  }, [draw, pushNdiFrame])

  useEffect(() => {
    // Set initial canvas size
    const canvas = canvasRef.current
    if (canvas) {
      canvas.width = 1920
      canvas.height = 1080
      const ctx = canvas.getContext("2d")
      if (ctx) {
        ctx.fillStyle = "#000"
        ctx.fillRect(0, 0, 1920, 1080)
      }
    }

    const currentWindow = getCurrentWebviewWindow()
    logDebug("Listener registration started", { label: currentWindow.label })
    const unlisten = currentWindow.listen<BroadcastPayload>(
      "broadcast:verse-update",
      (event) => {
        latestData.current = {
          ...event.payload,
          theme: normalizeTheme(event.payload.theme),
        }
        preloadThemeAssets(event.payload.theme)
        const media = event.payload.media
        if (media?.kind === "image") loadImage(media)
        else imageRef.current = null
        playerRef.current?.load(media ?? null)
        runBackgroundVideo(latestData.current)
        logDebug("Received broadcast:verse-update", {
          hasVerse: Boolean(event.payload.verse),
          themeId: event.payload.theme.id,
        })
        draw()
        pushNdiBurst()
      }
    )

    const unlistenNdiConfig = currentWindow.listen<NdiConfigEventPayload>(
      "broadcast:ndi-config",
      (event) => {
        ndiConfigRef.current = event.payload
        logDebug("Received broadcast:ndi-config", event.payload)
        // Push burst when NDI becomes active
        if (event.payload.active) pushNdiBurst()
      }
    )

    // Request current NDI status on mount (fixes race condition
    // where NDI is started before this window opens)
    void invoke<{
      active: boolean
      width: number
      height: number
      fps: number
    } | null>("get_ndi_status", { outputId: OUTPUT_ID })
      .then((status) => {
        if (status && status.active) {
          ndiConfigRef.current = {
            active: true,
            fps: status.fps,
            width: status.width,
            height: status.height,
          }
          logDebug("Fetched NDI status on mount", status)
        }
      })
      .catch(() => {
        // Command may not exist yet
      })

    // Redraw whenever a theme webfont finishes loading (the renderer requests
    // them on demand) so frames drawn against fallback metrics are replaced.
    const unsubscribeFonts = onThemeFontsLoaded(() => {
      textLayerDataRef.current = null
      draw()
      pushNdiBurst()
    })

    void currentWindow
      .emitTo("main", "broadcast:output-ready", { outputId: OUTPUT_ID })
      .then(() => {
        logDebug("Sent broadcast:output-ready")
      })
      .catch(() => {
        console.warn("[broadcast-output] failed to send output-ready event")
      })

    return () => {
      unsubscribeFonts()
      unlisten.then((fn) => fn())
      unlistenNdiConfig.then((fn) => fn())
    }
  }, [draw, loadImage, logDebug, preloadThemeAssets, pushNdiFrame, pushNdiBurst, runBackgroundVideo])

  // Slow keepalive: push one frame every 2s if idle (prevents NDI receivers from dropping the source)
  useEffect(() => {
    const timer = setInterval(() => {
      if (!ndiConfigRef.current.active) return
      const elapsed = Date.now() - lastPushRef.current
      if (elapsed > 2000) void pushNdiFrame()
    }, 2000)
    return () => clearInterval(timer)
  }, [pushNdiFrame])

  return (
    <canvas
      ref={canvasRef}
      style={{
        width: "100vw",
        height: "100vh",
        display: "block",
        objectFit: "contain",
      }}
    />
  )
}

const root = document.getElementById("broadcast-root")!
createRoot(root).render(<BroadcastCanvas />)
