import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { PlaybackBar } from "./playback-bar"

const render = (time: number, duration: number, playing: boolean) =>
  renderToStaticMarkup(
    createElement(PlaybackBar, {
      time,
      duration,
      playing,
      onPlayPause: () => {},
      onRestart: () => {},
      onSeek: () => {},
    })
  )

describe("PlaybackBar", () => {
  it("shows time elapsed and time remaining", () => {
    const html = render(65.4, 200, true)
    expect(html).toContain(">1:05<")
    expect(html).toContain(">-2:15<")
  })

  it("offers pause, restart and a progress bar while playing", () => {
    const html = render(1, 10, true)
    expect(html).toContain('title="Pause"')
    expect(html).toContain('title="Restart"')
    expect(html).toContain('type="range"')
  })

  it("offers play when paused and never counts below zero", () => {
    const html = render(12, 0, false)
    expect(html).toContain('title="Play"')
    expect(html).toContain(">-0:00<")
  })
})
