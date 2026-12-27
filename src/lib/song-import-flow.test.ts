import { describe, expect, it } from "vitest"
import {
  canImport,
  conflicts,
  confirmationMessage,
  formatImportReport,
  needsConfirmation,
  summarisePreview,
} from "./song-import-flow"
import type { ImportPreview, ImportReport } from "@/types"

const basePreview: ImportPreview = {
  total: 6,
  newCount: 2,
  changedCount: 1,
  unchangedCount: 2,
  editedInRhemaCount: 1,
  failedCount: 0,
  items: [
    { sourceId: "a", title: "New One", status: "new" },
    { sourceId: "b", title: "New Two", status: "new" },
    { sourceId: "c", title: "Changed", status: "changed" },
    { sourceId: "d", title: "Same", status: "unchanged" },
    { sourceId: "e", title: "Same Too", status: "unchanged" },
    { sourceId: "f", title: "Ọlọrun Ńlá", status: "edited_in_rhema" },
  ],
  issues: [],
  sampleTitles: [],
}

describe("song import flow", () => {
  it("asks for confirmation only when songs would be overwritten", () => {
    expect(needsConfirmation(basePreview)).toBe(true)
    expect(
      needsConfirmation({
        ...basePreview,
        changedCount: 0,
        editedInRhemaCount: 0,
        items: basePreview.items.filter((i) => i.status === "new"),
      })
    ).toBe(false)
  })

  it("can import only when there is something to write", () => {
    expect(canImport(basePreview)).toBe(true)
    expect(
      canImport({
        ...basePreview,
        newCount: 0,
        changedCount: 0,
        editedInRhemaCount: 0,
      })
    ).toBe(false)
  })

  it("the confirmation states the overwrite count and names songs edited in Rhema", () => {
    const text = confirmationMessage(basePreview)
    expect(text).toContain("2 songs") // changed + edited
    expect(text).toContain("Ọlọrun Ńlá")
    expect(text.toLowerCase()).toContain("backup")
  })

  it("summarises the preview in plain words", () => {
    const lines = summarisePreview(basePreview)
    expect(lines).toContain("2 new songs will be added")
    expect(lines).toContain("1 song changed in VideoPsalm will be updated")
    expect(lines).toContain("2 songs are already up to date")
    expect(lines).toContain("1 song you edited in Rhema will be replaced by the VideoPsalm version")
  })

  it("uses singular wording for one song and omits zero lines", () => {
    const lines = summarisePreview({
      ...basePreview,
      newCount: 1,
      changedCount: 0,
      unchangedCount: 0,
      editedInRhemaCount: 0,
    })
    expect(lines).toEqual(["1 new song will be added"])
  })

  it("asks about matching titles and counts what is chosen", () => {
    const preview = {
      ...basePreview,
      items: [
        ...basePreview.items,
        { sourceId: "g", title: "Grace", status: "new" as const, titleMatch: true },
      ],
      newCount: 3,
    }
    expect(conflicts(preview).map((i) => i.title)).toEqual(["Changed", "Ọlọrun Ńlá", "Grace"])

    const keepAll = { c: "keep_both", f: "keep_both" } as const
    expect(needsConfirmation(preview, keepAll)).toBe(false)
    expect(summarisePreview(preview, keepAll)).toContain("5 new songs will be added")

    const replaceGrace = { ...keepAll, g: "replace" } as const
    expect(needsConfirmation(preview, replaceGrace)).toBe(true)
    expect(confirmationMessage(preview, replaceGrace)).toContain("1 song already in Rhema")
  })

  it("formats a saveable report with counts, backup, problems and duplicates", () => {
    const report: ImportReport = {
      backupPath: "/data/songs.bak-1.db",
      total: 5,
      imported: 3,
      updated: 1,
      skipped: 0,
      failed: 1,
      issues: [{ sourceName: "Song_48.json", sourceId: null, message: "Song has no lyrics" }],
      possibleDuplicates: ["Amazing Grace"],
    }
    const text = formatImportReport(report)
    expect(text).toContain("Added: 3")
    expect(text).toContain("Updated: 1")
    expect(text).toContain("/data/songs.bak-1.db")
    expect(text).toContain("Song_48.json: Song has no lyrics")
    expect(text).toContain("Amazing Grace")
  })
})
