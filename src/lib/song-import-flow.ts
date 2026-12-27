import type { ImportChoice, ImportPreview, ImportReport } from "@/types"

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`

export type Choices = Record<string, ImportChoice>

type Item = ImportPreview["items"][number]

const changed = (i: Item) => i.status === "changed" || i.status === "edited_in_rhema"

/** Songs that clash with one already in Rhema, so the operator can choose. */
export function conflicts(p: ImportPreview): Item[] {
  return p.items.filter((i) => changed(i) || i.titleMatch)
}

/** Unchosen: a changed song replaces, a same-title new song is kept beside. */
export function choiceFor(item: Item, choices: Choices): ImportChoice {
  return choices[item.sourceId ?? ""] ?? (changed(item) ? "replace" : "keep_both")
}

/** Songs already in Rhema that this import would overwrite. */
function replaced(p: ImportPreview, choices: Choices): Item[] {
  return conflicts(p).filter((i) => choiceFor(i, choices) === "replace")
}

export function needsConfirmation(p: ImportPreview, choices: Choices = {}): boolean {
  return replaced(p, choices).length > 0
}

export function canImport(p: ImportPreview): boolean {
  return p.newCount + p.changedCount + p.editedInRhemaCount > 0
}

/** Plain-language lines for the preview step. Zero counts are left out. */
export function summarisePreview(p: ImportPreview, choices: Choices = {}): string[] {
  const lines: string[] = []
  const out = replaced(p, choices)
  const kept = conflicts(p).filter((i) => choiceFor(i, choices) === "keep_both")
  const count = (items: Item[], status: Item["status"]) =>
    items.filter((i) => i.status === status).length
  const sameTitle = count(out, "new")
  const added = p.newCount - sameTitle + kept.filter(changed).length
  if (added > 0) {
    lines.push(`${plural(added, "new song", "new songs")} will be added`)
  }
  if (sameTitle > 0) {
    lines.push(`${plural(sameTitle, "song", "songs")} with a matching title will be replaced`)
  }
  const updated = p.changedCount - count(kept, "changed")
  if (updated > 0) {
    lines.push(`${plural(updated, "song", "songs")} changed in VideoPsalm will be updated`)
  }
  const edited = p.editedInRhemaCount - count(kept, "edited_in_rhema")
  if (edited > 0) {
    lines.push(
      `${plural(edited, "song", "songs")} you edited in Rhema will be replaced by the VideoPsalm version`
    )
  }
  if (p.unchangedCount > 0) {
    lines.push(`${plural(p.unchangedCount, "song is", "songs are")} already up to date`)
  }
  if (p.failedCount > 0) {
    lines.push(`${plural(p.failedCount, "song", "songs")} could not be read and will be skipped`)
  }
  return lines
}

/** The warning shown before overwriting. Names every song edited in Rhema. */
export function confirmationMessage(p: ImportPreview, choices: Choices = {}): string {
  const out = replaced(p, choices)
  const edited = out.filter((i) => i.status === "edited_in_rhema").map((i) => i.title)
  let text = `This will replace ${plural(out.length, "song", "songs")} already in Rhema with the VideoPsalm version.`
  if (edited.length > 0) {
    text += ` Songs you edited in Rhema that will be replaced: ${edited.join(", ")}.`
  }
  text +=
    " A backup of your songs is saved first, so you can get the old text back."
  return text
}

/** Text for the "Save report" button. */
export function formatImportReport(r: ImportReport): string {
  const out: string[] = [
    "VideoPsalm song import report",
    "",
    `Songs in file: ${r.total}`,
    `Added: ${r.imported}`,
    `Updated: ${r.updated}`,
    `Already up to date: ${r.skipped}`,
    `Could not import: ${r.failed}`,
  ]
  if (r.backupPath) {
    out.push("", `Backup of your songs before this import: ${r.backupPath}`)
  }
  if (r.issues.length > 0) {
    out.push("", "Problems:")
    for (const i of r.issues) out.push(`  - ${i.sourceName}: ${i.message}`)
  }
  if (r.possibleDuplicates.length > 0) {
    out.push("", "Added, but you may already have a song with the same title:")
    for (const t of r.possibleDuplicates) out.push(`  - ${t}`)
  }
  return out.join("\n") + "\n"
}
