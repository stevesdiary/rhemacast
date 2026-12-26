import { canAutoPresent } from "@/lib/auto-present-gate"
import { useState, useEffect, useCallback, useRef, useMemo } from "react"
import { invoke } from "@tauri-apps/api/core"
// Using native overflow-y-auto instead of Radix ScrollArea for reliable scrolling in flex layouts
import { Button } from "@/components/ui/button"
import {
  getTabNavigationResult,
  parseTypedReference,
  resolveSearchInput,
} from "@/lib/quick-search"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"
import {
  SearchIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  PlusIcon,
} from "lucide-react"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useBible, bibleActions, findLoadedVerse } from "@/hooks/use-bible"
import { presentVerse } from "@/hooks/use-broadcast"
import { useBibleStore, useQueueStore, useBroadcastStore } from "@/stores"
import type { Book, Verse, SemanticSearchResult } from "@/types"
import { isVerseQueueItem } from "@/types"
import { Input } from "@/components/ui/input"
import { searchContextWithFuse } from "@/lib/context-search"
import { mark } from "@/lib/latency-marks"

const RESULT_SOURCE_STYLES: Record<string, { text: string; label: string }> = {
  reference: { text: "text-amber-500", label: "Reference" },
  keyword: { text: "text-green-600", label: "Keyword" },
  semantic: { text: "text-indigo-300", label: "Semantic" },
}

/**
 * Source badges for a search result, with a real cosine percentage shown
 * only on semantic hits. Keyword ranks come from BM25 and reference hits
 * are exact — neither has an honest percentage to show.
 */
function ResultSourceBadges({ result }: { result: SemanticSearchResult }) {
  const sources = result.sources?.length ? result.sources : ["keyword"]
  return (
    <span className="mt-0.5 flex items-center gap-1">
      {sources.map((source) => {
        const style = RESULT_SOURCE_STYLES[source]
        if (!style) return null
        return (
          <span
            key={source}
            className={cn(
              "text-[0.5rem] font-medium tracking-wider uppercase",
              style.text
            )}
          >
            {style.label}
          </span>
        )
      })}
      {result.sources?.includes("semantic") && (
        <span className="text-[0.5rem] text-muted-foreground">
          {Math.round(result.similarity * 100)}%
        </span>
      )}
    </span>
  )
}

/** Highlights words from the query that appear in the text. */
function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query || query.length < 2) return <>{text}</>

  const queryWords = new Set(
    query
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  )
  if (queryWords.size === 0) return <>{text}</>

  // Split text into words while preserving whitespace/punctuation
  const parts = text.split(/(\s+)/)
  return (
    <>
      {parts.map((part, i) => {
        const cleaned = part.toLowerCase().replace(/[^a-z']/g, "")
        if (cleaned.length >= 2 && queryWords.has(cleaned)) {
          return (
            <mark
              key={i}
              className="rounded-[2px] bg-emerald-800/90 px-0.5 text-foreground"
            >
              {part}
            </mark>
          )
        }
        return <span key={i}>{part}</span>
      })}
    </>
  )
}

// Monotonic ticket so an older chapter load that resolves late can neither
// select its verse nor clear a newer navigation's pending target.
let navSeq = 0

export function SearchPanel({ embedded = false }: { embedded?: boolean } = {}) {
  // Set when something else navigates the Bible (a detection, "Present"), so
  // the chapter shows even though the box still holds a phrase.
  const [resultsHidden, setResultsHidden] = useState(false)
  const [selectedBook, setSelectedBook] = useState<Book | null>(null)
  const [chapter, setChapter] = useState(1)

  // EasyWorship-style autocomplete
  const [quickInput, setQuickInput] = useState("")
  const [showQuickVerses, setShowQuickVerses] = useState(false)
  const [quickVersesList, setQuickVersesList] = useState<Verse[]>([])

  const quickInputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const {
    translations,
    books,
    currentChapter,
    semanticResults,
    activeTranslationId,
    selectedVerse,
  } = useBible()

  const queueItems = useQueueStore((s) => s.items)
  const queuedVerseKeys = useMemo(() => {
    return new Set(
      queueItems
        .filter(isVerseQueueItem)
        .map(
          (item) =>
            `${item.verse.book_number}:${item.verse.chapter}:${item.verse.verse}`
        )
    )
  }, [queueItems])

  const selectedBookNumber = selectedBook?.book_number

  // One box for both searches: null means the text is not a reference.
  const reference = useMemo(
    () => resolveSearchInput(quickInput, books),
    [quickInput, books]
  )
  const phrase = reference ? "" : quickInput.trim()
  const showResults = phrase !== "" && !resultsHidden

  // Load initial data and default to Genesis 1:1
  useEffect(() => {
    bibleActions.loadTranslations().catch(console.error)
    bibleActions
      .loadBooks()
      .then(() => {
        useBibleStore.getState().setPendingNavigation({
          bookNumber: 1,
          chapter: 1,
          verse: 1,
        })
      })
      .catch(console.error)
  }, [])

  // Load chapter when book + chapter are set
  useEffect(() => {
    if (selectedBookNumber && chapter >= 1) {
      bibleActions.loadChapter(selectedBookNumber, chapter).catch(console.error)
    }
  }, [selectedBookNumber, chapter, activeTranslationId])

  // The highlight follows the store, not component state, so a remote command
  // or a keyboard shortcut moves it just as a click does. Matching on
  // book/chapter/verse is also what drops the highlight when the operator
  // changes chapter — the selected verse no longer belongs to what's on screen.
  const effectiveSelectedVerseId = useMemo(
    () =>
      findLoadedVerse(
        currentChapter,
        selectedVerse
          ? {
              bookNumber: selectedVerse.book_number,
              chapter: selectedVerse.chapter,
              verse: selectedVerse.verse,
            }
          : null
      )?.id ?? null,
    [currentChapter, selectedVerse]
  )

  // After a chapter reloads in a different translation the verse rows carry new
  // ids, so re-point the selection at the row that is actually on screen.
  useEffect(() => {
    if (!selectedVerse || currentChapter.length === 0) return
    const match = currentChapter.find(
      (v) =>
        v.book_number === selectedVerse.book_number &&
        v.chapter === selectedVerse.chapter &&
        v.verse === selectedVerse.verse
    )
    if (match && match.id !== selectedVerse.id) {
      bibleActions.selectVerse(match)
    }
  }, [currentChapter, selectedVerse])

  // The one place a verse row is scrolled into view. Driven by an explicit
  // reveal request rather than by `selectedVerse`, because `presentVerse`
  // selects a verse on every auto-live detection and must not drag the
  // operator's scroll position around mid-service.
  const revealRequest = useBibleStore((s) => s.revealRequest)
  useEffect(() => {
    if (revealRequest === 0) return
    const {
      selectedVerse: target,
      currentChapter: chapterVerses,
      revealBlock,
    } = useBibleStore.getState()
    const row = findLoadedVerse(
      chapterVerses,
      target
        ? {
            bookNumber: target.book_number,
            chapter: target.chapter,
            verse: target.verse,
          }
        : null
    )
    if (!row) return
    document
      .getElementById(`verse-${row.id}`)
      ?.scrollIntoView({ behavior: "smooth", block: revealBlock })
  }, [revealRequest])

  const applyNavigationSelection = useCallback(
    (book: Book, navChapter: number) => {
      setResultsHidden(true)
      setSelectedBook(book)
      setChapter(navChapter)
    },
    []
  )

  // Auto-navigate when a detection or "Present" click sets pendingNavigation
  useEffect(() => {
    let lastHandledKey: string | null = null

    const unsubscribe = useBibleStore.subscribe((state) => {
      const pendingNavigation = state.pendingNavigation
      if (!pendingNavigation) {
        lastHandledKey = null
        return
      }

      const {
        bookNumber,
        chapter: navChapter,
        verse: navVerse,
        present,
      } = pendingNavigation
      const pendingKey = `${bookNumber}:${navChapter}:${navVerse}:${present ? "live" : ""}`
      if (pendingKey === lastHandledKey) return

      const book = state.books.find((b) => b.book_number === bookNumber)
      if (!book) {
        // Unreachable navigation — clear it, or every later step chains off a
        // target that can never land. Reachable with no Bible database, where
        // the book list stays empty indefinitely.
        useBibleStore.getState().setPendingNavigation(null)
        return
      }

      lastHandledKey = pendingKey
      applyNavigationSelection(book, navChapter)

      navSeq += 1
      const ticket = navSeq

      // Load chapter explicitly, then select + reveal the verse.
      mark(`nav loadChapter start ${bookNumber} ${navChapter}:${navVerse}`)
      bibleActions
        .loadChapter(bookNumber, navChapter)
        .then((verses) => {
          mark(
            `nav loadChapter done ${bookNumber} ${navChapter}:${navVerse} n=${verses.length}`
          )
          if (ticket !== navSeq) return
          const target = verses.find((v) => v.verse === navVerse)
          if (target) {
            bibleActions.selectVerse(target)
            if (present) void presentVerse(target)
            useBibleStore.getState().requestVerseReveal("center")
          }
          const box = quickInputRef.current
          if (!(box && document.activeElement === box && box.value)) {
            panelRef.current?.focus()
          }
        })
        .catch(console.error)
        .finally(() => {
          // Only the newest load may clear the pending target; a stale one would
          // wipe the cursor the next step is chaining off.
          if (ticket === navSeq)
            useBibleStore.getState().setPendingNavigation(null)
        })
    })

    return unsubscribe
  }, [applyNavigationSelection])

  const handleVerseClick = useCallback((verse: Verse) => {
    bibleActions.selectVerse(verse)
    const { isLive } = useBroadcastStore.getState()
    if (isLive && canAutoPresent()) {
      void presentVerse(verse)
    }
    panelRef.current?.focus()
  }, [])

  const handleVerseDoubleClick = useCallback((verse: Verse) => {
    bibleActions.selectVerse(verse)
    void presentVerse(verse)
    panelRef.current?.focus()
  }, [])

  // Keyboard navigation listener (ArrowDown, ArrowUp, ArrowLeft, ArrowRight, Enter)
  // Scoped to Bible panel when it is the actively worked pane.
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return

      // Don't intercept when user is typing in an input
      const activeElement = document.activeElement
      const isInput =
        activeElement instanceof HTMLInputElement ||
        activeElement instanceof HTMLTextAreaElement ||
        activeElement?.getAttribute("contenteditable") === "true"
      if (isInput) return

      // Don't intercept when a modal or dialog is open
      const isModalOpen = Boolean(
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [data-state="open"][data-slot*="dialog"]'
        )
      )
      if (isModalOpen) return

      // Don't intercept if focus is inside another specific pane
      const isQueueActive = Boolean(
        activeElement?.closest('[data-slot="queue-panel"]')
      )
      const isSongWorkAreaActive = Boolean(
        activeElement?.closest('[data-slot="song-work-area-panel"]')
      )
      const isSongsSearchActive = Boolean(
        activeElement?.closest('[data-slot="songs-search-panel"]')
      )
      const isLexiconActive = Boolean(
        activeElement?.closest('[data-slot="concordance-search-panel"]')
      )
      if (
        isQueueActive ||
        isSongWorkAreaActive ||
        isSongsSearchActive ||
        isLexiconActive
      ) {
        return
      }

      // Panel must be visible (not hidden by tab switching)
      if (panelRef.current && panelRef.current.offsetParent === null) {
        return
      }

      if (showResults) return

      const isNavKey =
        e.key === "ArrowDown" ||
        e.key === "ArrowUp" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "Enter"

      if (!isNavKey) return

      const { isLive } = useBroadcastStore.getState()
      const shouldPresent = Boolean(isLive && canAutoPresent())

      if (e.key === "ArrowDown") {
        e.preventDefault()
        void bibleActions.stepVerse("next", { present: shouldPresent })
      } else if (e.key === "ArrowUp") {
        e.preventDefault()
        void bibleActions.stepVerse("prev", { present: shouldPresent })
      } else if (e.key === "ArrowLeft") {
        e.preventDefault()
        if (chapter > 1) {
          setChapter((c) => c - 1)
        }
      } else if (e.key === "ArrowRight") {
        e.preventDefault()
        setChapter((c) => c + 1)
      } else if (e.key === "Enter") {
        const { selectedVerse } = useBibleStore.getState()
        if (selectedVerse) {
          e.preventDefault()
          void presentVerse(selectedVerse)
        }
      }
    }

    window.addEventListener("keydown", handleGlobalKeyDown)
    return () => window.removeEventListener("keydown", handleGlobalKeyDown)
  }, [showResults, chapter])

  // Context search — hybrid backend (vector + FTS5 BM25) as primary,
  // Fuse.js fallback when semantic model is not loaded.
  const contextSearchRequestIdRef = useRef(0)

  const runContextSearch = useCallback(
    async (query: string, translationId: number) => {
      const requestId = ++contextSearchRequestIdRef.current
      const isStale = () => requestId !== contextSearchRequestIdRef.current

      // A fully-typed reference ("John 3:16", "jn 3 16", "1 cor 13:4") pins
      // the exact verse at the top; hybrid search still runs beneath it.
      let referenceResult: SemanticSearchResult | null = null
      const reference = parseTypedReference(
        query,
        useBibleStore.getState().books
      )
      if (reference) {
        const verse = await invoke<Verse | null>("get_verse", {
          translationId,
          bookNumber: reference.book.book_number,
          chapter: reference.chapter,
          verse: reference.verse,
        }).catch(() => null)
        if (isStale()) return
        if (verse) {
          referenceResult = {
            verse_ref: `${verse.book_name} ${verse.chapter}:${verse.verse}`,
            verse_text: verse.text,
            book_name: verse.book_name,
            book_number: verse.book_number,
            chapter: verse.chapter,
            verse: verse.verse,
            similarity: 1,
            sources: ["reference"],
          }
        }
      }

      const pinReference = (results: SemanticSearchResult[]) => {
        if (!referenceResult) return results
        const pinned = referenceResult
        return [
          pinned,
          ...results.filter(
            (r) =>
              r.book_number !== pinned.book_number ||
              r.chapter !== pinned.chapter ||
              r.verse !== pinned.verse
          ),
        ]
      }

      // Primary: hybrid search backend (combines vector + FTS5 BM25)
      const hybridResults = await invoke<SemanticSearchResult[]>(
        "semantic_search",
        { query, limit: 15 }
      ).catch(() => null)

      if (isStale()) return

      if ((hybridResults && hybridResults.length > 0) || referenceResult) {
        useBibleStore
          .getState()
          .setSemanticResults(pinReference(hybridResults ?? []))
        return
      }

      // Fallback: client-side Fuse.js when semantic model is not loaded
      const fuseResults = await searchContextWithFuse(
        query,
        translationId,
        15
      ).catch(() => [])
      if (isStale()) return
      useBibleStore.getState().setSemanticResults(pinReference(fuseResults))
    },
    []
  )

  useEffect(() => {
    if (phrase.length < 5) {
      contextSearchRequestIdRef.current += 1
      useBibleStore.getState().setSemanticResults([])
      return
    }
    const timer = setTimeout(() => {
      runContextSearch(phrase, activeTranslationId).catch(console.error)
    }, 280)
    return () => clearTimeout(timer)
  }, [phrase, activeTranslationId, runContextSearch])

  const quickSuggestion = reference?.suggestion ?? ""

  // Side effects only: navigation + verse loading
  useEffect(() => {
    const result = reference
    if (!result?.matchedBook) return
    const { matchedBook, chapter: toChapter, verse, stage } = result

    // A bare book name may be the first word of a phrase ("am I my
    // brother's keeper"), so wait for a pause before jumping there.
    const timer = setTimeout(
      () => {
        if (toChapter && verse) {
          useBibleStore.getState().setPendingNavigation({
            bookNumber: matchedBook.book_number,
            chapter: toChapter,
            verse,
          })

          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              if (
                quickInputRef.current &&
                document.activeElement !== quickInputRef.current
              ) {
                quickInputRef.current.focus()
              }
            })
          })
        }

        if ((stage === "chapter" || stage === "verse") && toChapter) {
          invoke<Verse[]>("get_chapter", {
            translationId: activeTranslationId,
            bookNumber: matchedBook.book_number,
            chapter: toChapter,
          })
            .then((verses) => {
              setQuickVersesList(verses)
              setShowQuickVerses(true)
            })
            .catch(console.error)
        }
      },
      stage === "book" ? 300 : 0
    )
    return () => clearTimeout(timer)
  }, [reference, activeTranslationId])

  // Derive dropdown visibility: only show when autocomplete stage is chapter/verse
  const shouldShowVerseDropdown =
    showQuickVerses &&
    (reference?.stage === "chapter" || reference?.stage === "verse")

  const handleQuickKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      // Tab or → accepts suggestion and advances to NEXT STAGE
      if (
        (e.key === "Tab" || e.key === "ArrowRight") &&
        quickSuggestion &&
        quickSuggestion !== quickInput
      ) {
        e.preventDefault()
        const nextInput = getTabNavigationResult(quickInput, quickSuggestion)
        setQuickInput(nextInput)
        return
      }

      // Enter commits the typed reference: send it live and clear the input
      if (e.key === "Enter") {
        e.preventDefault()
        const result = reference
        if (!result) return // a phrase: its results are already listed
        if (result.matchedBook && result.chapter && result.verse) {
          const { isLive } = useBroadcastStore.getState()
          const shouldPresent = Boolean(isLive && canAutoPresent())
          useBibleStore.getState().setPendingNavigation({
            bookNumber: result.matchedBook.book_number,
            chapter: result.chapter,
            verse: result.verse,
            present: shouldPresent,
          })
        }
        setQuickInput("")
        setShowQuickVerses(false)
        return
      }

      // Escape clears
      if (e.key === "Escape") {
        e.preventDefault()
        setQuickInput("")
        setShowQuickVerses(false)
        return
      }
    },
    [quickInput, quickSuggestion, reference]
  )

  const handleQuickVerseClick = useCallback((verse: Verse) => {
    const { isLive } = useBroadcastStore.getState()
    const shouldPresent = Boolean(isLive && canAutoPresent())
    useBibleStore.getState().setPendingNavigation({
      bookNumber: verse.book_number,
      chapter: verse.chapter,
      verse: verse.verse,
      present: shouldPresent,
    })
    setQuickInput("")
    setShowQuickVerses(false)
  }, [])

  return (
    <div
      ref={panelRef}
      data-slot="search-panel"
      tabIndex={0}
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-hidden outline-none",
        embedded ? "h-full w-full" : "rounded-lg border border-border bg-card"
      )}
    >
      {/* STICKY: search input */}
      <div className="flex min-h-11 shrink-0 items-center border-b border-border">
        <div className="flex flex-1 items-center gap-2 px-3">
          {/* EasyWorship-style autocomplete */}
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
            {/* Suggestion overlay */}
            {quickSuggestion && quickSuggestion !== quickInput && (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center pr-3 pl-7">
                <span className="text-xs font-normal">
                  <span className="text-foreground">{quickInput}</span>
                  <span className="text-gray-500 dark:text-gray-400">
                    {quickSuggestion.slice(quickInput.length)}
                  </span>
                </span>
              </div>
            )}

            {/* Actual input */}
            <Input
              ref={quickInputRef}
              data-tour="quick-nav"
              value={quickInput}
              onChange={(e) => {
                setQuickInput(e.target.value)
                setResultsHidden(false)
              }}
              onKeyDown={handleQuickKeyDown}
              placeholder="John 3:16, or words like: do not be afraid"
              className={cn(
                "relative h-7 bg-background pl-7 text-xs",
                quickSuggestion && quickSuggestion !== quickInput
                  ? "text-transparent"
                  : ""
              )}
              style={
                quickSuggestion && quickSuggestion !== quickInput
                  ? {
                      caretColor: "var(--foreground)",
                    }
                  : undefined
              }
            />

            {/* Verse dropdown */}
            {shouldShowVerseDropdown && quickVersesList.length > 0 && (
              <div className="absolute top-full right-0 left-0 z-50 mt-1 max-h-64 overflow-y-auto rounded-md border border-border bg-popover shadow-lg">
                <div className="p-1">
                  {quickVersesList.map((verse) => (
                    <button
                      key={verse.id}
                      onClick={() => handleQuickVerseClick(verse)}
                      className="flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground"
                    >
                      <span className="w-6 shrink-0 text-right font-semibold text-primary">
                        {verse.verse}
                      </span>
                      <span className="line-clamp-1 flex-1 text-muted-foreground">
                        {verse.text}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <Select
            value={String(activeTranslationId)}
            onValueChange={async (v) => {
              const id = Number(v)
              try {
                await invoke("set_active_translation", { translationId: id })
                useBibleStore.getState().setActiveTranslation(id)
              } catch (err) {
                console.error(err)
              }
            }}
          >
            <SelectTrigger size="sm" className="h-7 w-[72px] shrink-0 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {translations.map((t) => (
                <SelectItem key={t.id} value={String(t.id)}>
                  {t.abbreviation}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Chapter view */}
      {!showResults && (
        <>
          {/* STICKY: Chapter header */}

          <div className="flex min-h-9 shrink-0 items-center justify-between border-b border-border px-3 py-2">
            {selectedBook ? (
              <h3 className="text-sm font-semibold text-foreground">
                {selectedBook.name} {chapter}
              </h3>
            ) : null}
            {selectedBook ? (
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => {
                    if (chapter > 1) {
                      setChapter((c) => c - 1)
                    }
                  }}
                  disabled={chapter <= 1}
                >
                  <ArrowLeftIcon className="size-3" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => {
                    setChapter((c) => c + 1)
                  }}
                >
                  <ArrowRightIcon className="size-3" />
                </Button>
              </div>
            ) : null}
          </div>

          {/* SCROLLABLE: Verse list only */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-0 p-2">
              {currentChapter.map((verse) => (
                <div
                  key={verse.id}
                  id={`verse-${verse.id}`}
                  onClick={() => handleVerseClick(verse)}
                  onDoubleClick={() => handleVerseDoubleClick(verse)}
                  className={cn(
                    "group flex cursor-pointer items-center gap-3 rounded-lg p-3 transition-colors",
                    verse.id === effectiveSelectedVerseId
                      ? "border border-lime-500/50 bg-lime-500/10"
                      : "border border-transparent hover:bg-muted/50"
                  )}
                >
                  <span className="w-6 shrink-0 text-right text-sm font-semibold text-primary">
                    {verse.verse}
                  </span>
                  <p className="flex-1 text-sm leading-relaxed text-foreground/80">
                    {verse.text}
                  </p>
                  {queuedVerseKeys.has(
                    `${verse.book_number}:${verse.chapter}:${verse.verse}`
                  ) ? (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            className="flex size-6 shrink-0 cursor-pointer items-center justify-center"
                            onClick={(e) => {
                              e.stopPropagation()
                              const store = useQueueStore.getState()
                              const idx = store.findDuplicate(
                                verse.book_number,
                                verse.chapter,
                                verse.verse
                              )
                              if (idx !== -1) {
                                store.flashItem(store.items[idx].id)
                                document
                                  .querySelector(
                                    `[data-slot="queue-panel"] [data-queue-idx="${idx}"]`
                                  )
                                  ?.scrollIntoView({
                                    behavior: "smooth",
                                    block: "nearest",
                                  })
                              }
                            }}
                          >
                            <CheckIcon className="size-4 text-ai-direct" />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="left">
                          Already in queue
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  ) : (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className={cn(
                              "shrink-0 opacity-0 transition-opacity group-hover:opacity-100",
                              verse.id === effectiveSelectedVerseId
                                ? "hover:bg-lime-500/20 hover:text-lime-500"
                                : "bg-primary/40! text-primary-foreground hover:bg-primary!"
                            )}
                            onClick={(e) => {
                              e.stopPropagation()
                              useQueueStore.getState().addItem({
                                id: crypto.randomUUID(),
                                type: "verse",
                                verse,
                                reference: `${verse.book_name} ${verse.chapter}:${verse.verse}`,
                                confidence: 1,
                                source: "manual",
                                added_at: Date.now(),
                              })
                            }}
                          >
                            <PlusIcon className="size-3" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="left">
                          Add to queue
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {/* Context results */}
      {showResults && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex flex-col gap-0 p-2">
            {phrase.length < 5 && (
              <p className="p-4 text-center text-xs text-muted-foreground">
                Keep typing to search by context...
              </p>
            )}
            {phrase.length >= 5 && semanticResults.length === 0 && (
              <p className="p-4 text-center text-xs text-muted-foreground">
                No results found
              </p>
            )}
            {semanticResults.map((result, idx) => (
              <div
                key={`${result.book_number}-${result.chapter}-${result.verse}-${idx}`}
                onClick={() => {
                  const verse: Verse = {
                    id: 0,
                    translation_id: activeTranslationId,
                    book_number: result.book_number,
                    book_name: result.book_name,
                    book_abbreviation: "",
                    chapter: result.chapter,
                    verse: result.verse,
                    text: result.verse_text,
                  }
                  bibleActions.selectVerse(verse)
                  const { isLive } = useBroadcastStore.getState()
                  if (isLive && canAutoPresent()) {
                    void presentVerse(verse)
                  }
                  panelRef.current?.focus()
                }}
                onDoubleClick={() => {
                  const verse: Verse = {
                    id: 0,
                    translation_id: activeTranslationId,
                    book_number: result.book_number,
                    book_name: result.book_name,
                    book_abbreviation: "",
                    chapter: result.chapter,
                    verse: result.verse,
                    text: result.verse_text,
                  }
                  bibleActions.selectVerse(verse)
                  void presentVerse(verse)
                  panelRef.current?.focus()
                }}
                className="group relative flex cursor-pointer flex-col gap-1 rounded-lg p-3 transition-colors hover:bg-muted/50"
              >
                <div className="flex shrink-0 flex-row items-start gap-2">
                  <span className="text-xs font-semibold">
                    {result.book_name} {result.chapter}:{result.verse}
                  </span>
                  <ResultSourceBadges result={result} />
                </div>
                <p className="flex-1 text-xs leading-relaxed text-muted-foreground">
                  <HighlightedText text={result.verse_text} query={phrase} />
                </p>
                {queuedVerseKeys.has(
                  `${result.book_number}:${result.chapter}:${result.verse}`
                ) ? (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span
                          className="absolute top-1/2 right-2 flex size-6 shrink-0 -translate-y-1/2 cursor-pointer items-center justify-center"
                          onClick={(e) => {
                            e.stopPropagation()
                            const store = useQueueStore.getState()
                            const idx = store.findDuplicate(
                              result.book_number,
                              result.chapter,
                              result.verse
                            )
                            if (idx !== -1) {
                              store.flashItem(store.items[idx].id)
                              document
                                .querySelector(
                                  `[data-slot="queue-panel"] [data-queue-idx="${idx}"]`
                                )
                                ?.scrollIntoView({
                                  behavior: "smooth",
                                  block: "nearest",
                                })
                            }
                          }}
                        >
                          <CheckIcon className="size-4 text-ai-direct" />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent side="left">
                        Already in queue
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                ) : (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className="absolute top-1/2 right-2 shrink-0 -translate-y-1/2 bg-primary text-primary-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-primary/80"
                          onClick={(e) => {
                            e.stopPropagation()
                            useQueueStore.getState().addItem({
                              id: crypto.randomUUID(),
                              type: "verse",
                              verse: {
                                id: 0,
                                translation_id: activeTranslationId,
                                book_number: result.book_number,
                                book_name: result.book_name,
                                book_abbreviation: "",
                                chapter: result.chapter,
                                verse: result.verse,
                                text: result.verse_text,
                              },
                              reference: `${result.book_name} ${result.chapter}:${result.verse}`,
                              confidence: result.similarity,
                              source: "manual",
                              added_at: Date.now(),
                            })
                          }}
                        >
                          <PlusIcon className="size-3" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="left">Add to queue</TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
