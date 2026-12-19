import type { ImportPreview, ImportReport } from "@/types"

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`

/** Songs already in Rhema that this import would overwrite. */
function overwriteCount(p: ImportPreview): number {
  return p.changedCount + p.editedInRhemaCount
}

export function needsConfirmation(p: ImportPreview): boolean {
  return overwriteCount(p) > 0
}

export function canImport(p: ImportPreview): boolean {
  return p.newCount + overwriteCount(p) > 0
}

/** Plain-language lines for the preview step. Zero counts are left out. */
export function summarisePreview(p: ImportPreview): string[] {
  const lines: string[] = []
  if (p.newCount > 0) {
    lines.push(`${plural(p.newCount, "new song", "new songs")} will be added`)
  }
  if (p.changedCount > 0) {
    lines.push(
      `${plural(p.changedCount, "song", "songs")} changed in VideoPsalm will be updated`
    )
  }
  if (p.editedInRhemaCount > 0) {
    lines.push(
      `${plural(p.editedInRhemaCount, "song", "songs")} you edited in Rhema will be replaced by the VideoPsalm version`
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
export function confirmationMessage(p: ImportPreview): string {
  const n = overwriteCount(p)
  const edited = p.items
    .filter((i) => i.status === "edited_in_rhema")
    .map((i) => i.title)
  let text = `This will replace ${plural(n, "song", "songs")} already in Rhema with the VideoPsalm version.`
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
