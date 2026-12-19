import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DISMISS_SUPPRESSION_MS, useDetectionStore } from "./detection-store"
import type { DetectionResult, SongDetectionPayload } from "@/types"

function detection(overrides: Partial<DetectionResult>): DetectionResult {
  return {
    verse_ref: "John 3:16",
    verse_text: "For God so loved the world",
    book_name: "John",
    book_number: 43,
    chapter: 3,
    verse: 16,
    confidence: 0.75,
    source: "semantic",
    auto_queued: false,
    transcript_snippet: "",
    is_chapter_only: false,
    ...overrides,
  }
}

describe("detection store addDetections", () => {
  beforeEach(() => {
    useDetectionStore.setState({ detections: [] })
  })

  it("replaces the previous semantic batch with the new one", () => {
    const store = useDetectionStore.getState()
    store.addDetections([
      detection({ verse_ref: "Hebrews 13:25", confidence: 0.75 }),
      detection({ verse_ref: "Isaiah 53:5", confidence: 0.71 }),
    ])
    useDetectionStore
      .getState()
      .addDetections([
        detection({ verse_ref: "Romans 3:1", confidence: 0.75 }),
        detection({ verse_ref: "1 Corinthians 9:20", confidence: 0.71 }),
      ])

    const semantic = useDetectionStore
      .getState()
      .detections.filter((d) => d.source === "semantic")
    expect(semantic.map((d) => d.verse_ref)).toEqual([
      "Romans 3:1",
      "1 Corinthians 9:20",
    ])
  })

  it("keeps semantic batch in backend rank order, not confidence-resorted", () => {
    useDetectionStore
      .getState()
      .addDetections([
        detection({ verse_ref: "Romans 3:1", confidence: 0.71 }),
        detection({ verse_ref: "1 Corinthians 9:20", confidence: 0.75 }),
      ])

    const refs = useDetectionStore.getState().detections.map((d) => d.verse_ref)
    expect(refs).toEqual(["Romans 3:1", "1 Corinthians 9:20"])
  })

  it("preserves direct detection history across semantic batches", () => {
    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "Hebrews 12:14",
        source: "direct",
        confidence: 1.0,
      }),
    ])
    useDetectionStore
      .getState()
      .addDetections([detection({ verse_ref: "Romans 3:1", confidence: 0.75 })])

    const detections = useDetectionStore.getState().detections
    expect(detections.some((d) => d.verse_ref === "Hebrews 12:14")).toBe(true)
    expect(detections.some((d) => d.verse_ref === "Romans 3:1")).toBe(true)
  })

  it("keeps the previous semantic batch when a direct-only batch arrives", () => {
    useDetectionStore
      .getState()
      .addDetections([detection({ verse_ref: "Romans 3:1", confidence: 0.75 })])
    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "Hebrews 12:14",
        source: "direct",
        confidence: 1.0,
      }),
    ])

    const semantic = useDetectionStore
      .getState()
      .detections.filter((d) => d.source === "semantic")
    expect(semantic.map((d) => d.verse_ref)).toEqual(["Romans 3:1"])
  })

  it("dedups direct detections by reference, newest first", () => {
    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "Hebrews 12:14",
        source: "direct",
        confidence: 0.9,
      }),
      detection({
        verse_ref: "John 3:16",
        source: "direct",
        confidence: 0.95,
      }),
    ])
    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "Hebrews 12:14",
        source: "direct",
        confidence: 1.0,
      }),
    ])

    const direct = useDetectionStore
      .getState()
      .detections.filter((d) => d.source === "direct")
    expect(direct.map((d) => d.verse_ref)).toEqual([
      "Hebrews 12:14",
      "John 3:16",
    ])
    expect(direct[0].confidence).toBe(1.0)
  })
})

describe("detection store dismissDetection", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useDetectionStore.setState({ detections: [], dismissed: {} })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("removes the dismissed detection from the list", () => {
    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "Psalm 23:1",
        source: "direct",
        confidence: 1.0,
      }),
      detection({
        verse_ref: "John 3:16",
        source: "direct",
        confidence: 0.9,
      }),
    ])

    useDetectionStore.getState().dismissDetection("Psalm 23:1", "direct")

    const refs = useDetectionStore.getState().detections.map((d) => d.verse_ref)
    expect(refs).toEqual(["John 3:16"])
  })

  it("leaves the same reference in the other source column", () => {
    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "Psalm 23:1",
        source: "direct",
        confidence: 1.0,
      }),
      detection({
        verse_ref: "Psalm 23:1",
        source: "semantic",
        confidence: 0.7,
      }),
    ])

    useDetectionStore.getState().dismissDetection("Psalm 23:1", "direct")

    const remaining = useDetectionStore.getState().detections
    expect(remaining.map((d) => d.source)).toEqual(["semantic"])
  })

  it("suppresses a re-detection of a dismissed reference", () => {
    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "Psalm 23:1",
        source: "direct",
        confidence: 1.0,
      }),
    ])
    useDetectionStore.getState().dismissDetection("Psalm 23:1", "direct")

    vi.advanceTimersByTime(1000)
    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "Psalm 23:1",
        source: "direct",
        confidence: 1.0,
      }),
    ])

    expect(useDetectionStore.getState().detections).toEqual([])
  })

  it("allows the reference again once the suppression window expires", () => {
    useDetectionStore.getState().dismissDetection("Psalm 23:1", "direct")

    vi.advanceTimersByTime(DISMISS_SUPPRESSION_MS)
    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "Psalm 23:1",
        source: "direct",
        confidence: 1.0,
      }),
    ])

    const refs = useDetectionStore.getState().detections.map((d) => d.verse_ref)
    expect(refs).toEqual(["Psalm 23:1"])
  })

  it("suppresses only the dismissed source, not the same ref from elsewhere", () => {
    useDetectionStore.getState().dismissDetection("Psalm 23:1", "direct")

    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "Psalm 23:1",
        source: "semantic",
        confidence: 0.7,
      }),
    ])

    const refs = useDetectionStore.getState().detections.map((d) => d.verse_ref)
    expect(refs).toEqual(["Psalm 23:1"])
  })

  it("reports whether a reference is currently dismissed", () => {
    useDetectionStore.getState().dismissDetection("Psalm 23:1", "direct")

    expect(
      useDetectionStore.getState().isDismissed("Psalm 23:1", "direct")
    ).toBe(true)
    expect(
      useDetectionStore.getState().isDismissed("Psalm 23:1", "semantic")
    ).toBe(false)

    vi.advanceTimersByTime(DISMISS_SUPPRESSION_MS)
    expect(
      useDetectionStore.getState().isDismissed("Psalm 23:1", "direct")
    ).toBe(false)
  })

  it("clears suppression when all detections are cleared", () => {
    useDetectionStore.getState().dismissDetection("Psalm 23:1", "direct")

    useDetectionStore.getState().clearDetections()
    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "Psalm 23:1",
        source: "direct",
        confidence: 1.0,
      }),
    ])

    const refs = useDetectionStore.getState().detections.map((d) => d.verse_ref)
    expect(refs).toEqual(["Psalm 23:1"])
  })

  it("drops expired entries from the suppression map", () => {
    useDetectionStore.getState().dismissDetection("Psalm 23:1", "direct")

    vi.advanceTimersByTime(DISMISS_SUPPRESSION_MS)
    useDetectionStore.getState().addDetections([
      detection({
        verse_ref: "John 3:16",
        source: "direct",
        confidence: 1.0,
      }),
    ])

    expect(useDetectionStore.getState().dismissed).toEqual({})
  })

  it("handles concordance detections adding, deduping, and dismissing", () => {
    const entry1 = {
      id: 1,
      strongs_number: "G2540",
      language: "greek" as const,
      lemma: "καιρός",
      translit: "kairos",
      translit_clean: "kairos",
      strongs_def: "an occasion, set time",
      kjv_def: "season, time",
    }
    const entry2 = {
      id: 2,
      strongs_number: "G4487",
      language: "greek" as const,
      lemma: "ῥῆμα",
      translit: "rhema",
      translit_clean: "rhema",
      strongs_def: "spoken utterance",
      kjv_def: "word, saying",
    }

    useDetectionStore.getState().addConcordanceDetections([
      {
        entry: entry1,
        confidence: 0.95,
        matched_term: "kairos",
        transcript_snippet: "in the Greek, kairos",
        trigger_phrase: "in the Greek, kairos",
      },
    ])

    expect(useDetectionStore.getState().concordanceDetections).toHaveLength(1)
    expect(useDetectionStore.getState().concordanceDetections[0].entry.strongs_number).toBe("G2540")

    // Adding second entry
    useDetectionStore.getState().addConcordanceDetections([
      {
        entry: entry2,
        confidence: 0.92,
        matched_term: "rhema",
        transcript_snippet: "a rhema word",
      },
    ])
    expect(useDetectionStore.getState().concordanceDetections).toHaveLength(2)

    // Dismissing entry1
    useDetectionStore.getState().dismissConcordanceDetection("G2540")
    expect(useDetectionStore.getState().concordanceDetections).toHaveLength(1)
    expect(useDetectionStore.getState().concordanceDetections[0].entry.strongs_number).toBe("G4487")

    // Clear all
    useDetectionStore.getState().clearConcordanceDetections()
    expect(useDetectionStore.getState().concordanceDetections).toHaveLength(0)
  })
})

describe("detection store song detections", () => {
  const song = (overrides: Partial<SongDetectionPayload> = {}): SongDetectionPayload => ({
    song_id: 1,
    title: "River Song",
    author: null,
    confidence: 0.7,
    source: "semantic",
    matched_line: "mighty river flowing",
    section_label: "Verse 1",
    transcript_snippet: "mighty river",
    sounded_sung: true,
    ...overrides,
  })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-19T12:00:00Z"))
    useDetectionStore.setState({
      songDetections: [],
      singingScore: 0,
      dismissed: {},
      detections: [],
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("a new detection for the same song replaces the old card", () => {
    const s = useDetectionStore.getState()
    s.addSongDetections([song({ confidence: 0.6 })])
    useDetectionStore.getState().addSongDetections([song({ confidence: 0.8 })])
    const list = useDetectionStore.getState().songDetections
    expect(list).toHaveLength(1)
    expect(list[0].confidence).toBe(0.8)
    expect(list[0].received_at).toBe(Date.now())
  })

  it("a tier upgrade replaces and a later semantic hit never downgrades a direct card", () => {
    useDetectionStore.getState().addSongDetections([song({ source: "semantic" })])
    useDetectionStore
      .getState()
      .addSongDetections([song({ source: "direct", confidence: 0.9 })])
    expect(useDetectionStore.getState().songDetections[0].source).toBe("direct")
    useDetectionStore
      .getState()
      .addSongDetections([song({ source: "semantic", confidence: 0.6 })])
    const [card] = useDetectionStore.getState().songDetections
    expect(card.source).toBe("direct")
    expect(card.confidence).toBe(0.9)
  })

  it("a dismissed song stays hidden for the suppression window, then can return", () => {
    useDetectionStore.getState().addSongDetections([song()])
    useDetectionStore.getState().dismissSongDetection(1)
    expect(useDetectionStore.getState().songDetections).toHaveLength(0)
    expect(useDetectionStore.getState().isSongDismissed(1)).toBe(true)

    useDetectionStore.getState().addSongDetections([song()])
    expect(useDetectionStore.getState().songDetections).toHaveLength(0)

    vi.advanceTimersByTime(DISMISS_SUPPRESSION_MS + 1)
    expect(useDetectionStore.getState().isSongDismissed(1)).toBe(false)
    useDetectionStore.getState().addSongDetections([song()])
    expect(useDetectionStore.getState().songDetections).toHaveLength(1)
  })

  it("dismissing a song does not hide a verse card with the same text key", () => {
    useDetectionStore.getState().dismissSongDetection(1)
    expect(useDetectionStore.getState().isDismissed("1", "direct")).toBe(false)
  })

  it("drops cards not refreshed for 60 seconds on the next write", () => {
    useDetectionStore.getState().addSongDetections([song({ song_id: 1 })])
    vi.advanceTimersByTime(61_000)
    useDetectionStore.getState().addSongDetections([song({ song_id: 2, title: "Other" })])
    const ids = useDetectionStore.getState().songDetections.map((d) => d.song_id)
    expect(ids).toEqual([2])
  })

  it("keeps at most 6 cards, newest first", () => {
    for (let i = 1; i <= 8; i++) {
      useDetectionStore.getState().addSongDetections([song({ song_id: i, title: `S${i}` })])
      vi.advanceTimersByTime(10)
    }
    const ids = useDetectionStore.getState().songDetections.map((d) => d.song_id)
    expect(ids).toEqual([8, 7, 6, 5, 4, 3])
  })

  it("Clear all also clears songs", () => {
    useDetectionStore.getState().addSongDetections([song()])
    useDetectionStore.getState().clearDetections()
    expect(useDetectionStore.getState().songDetections).toEqual([])
  })

  it("clearSongDetections empties only songs", () => {
    useDetectionStore.setState({ detections: [detection({})] })
    useDetectionStore.getState().addSongDetections([song()])
    useDetectionStore.getState().clearSongDetections()
    expect(useDetectionStore.getState().songDetections).toEqual([])
    expect(useDetectionStore.getState().detections).toHaveLength(1)
  })

  it("setSingingScore clamps to 0..1 and ignores NaN", () => {
    const s = useDetectionStore.getState()
    s.setSingingScore(0.4)
    expect(useDetectionStore.getState().singingScore).toBe(0.4)
    s.setSingingScore(5)
    expect(useDetectionStore.getState().singingScore).toBe(1)
    s.setSingingScore(-2)
    expect(useDetectionStore.getState().singingScore).toBe(0)
    s.setSingingScore(Number.NaN)
    expect(useDetectionStore.getState().singingScore).toBe(0)
  })
})
