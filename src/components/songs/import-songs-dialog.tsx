import { useCallback, useEffect, useState } from "react"
import { open, save } from "@tauri-apps/plugin-dialog"
import { writeTextFile } from "@tauri-apps/plugin-fs"
import { listen } from "@tauri-apps/api/event"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { previewSongImport, runSongImport } from "@/stores/songs-store"
import {
  canImport,
  confirmationMessage,
  formatImportReport,
  needsConfirmation,
  summarisePreview,
} from "@/lib/song-import-flow"
import type { ImportPreview, ImportReport } from "@/types"

type Step =
  | { kind: "choose" }
  | { kind: "reading" }
  | { kind: "preview"; path: string; preview: ImportPreview }
  | { kind: "importing"; done: number; total: number }
  | { kind: "report"; report: ImportReport }

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
}

function errorText(err: unknown): string {
  return typeof err === "string" ? err : err instanceof Error ? err.message : String(err)
}

/** Mounted only while open, so each opening starts from a clean first step. */
export function ImportSongsDialog({ open: isOpen, onOpenChange }: Props) {
  if (!isOpen) return null
  return <ImportSongsDialogBody onOpenChange={onOpenChange} />
}

function ImportSongsDialogBody({
  onOpenChange,
}: Pick<Props, "onOpenChange">) {
  const [step, setStep] = useState<Step>({ kind: "choose" })
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)

  useEffect(() => {
    if (step.kind !== "importing") return
    let unlisten: (() => void) | undefined
    listen<{ done: number; total: number }>("song-import-progress", (e) =>
      setStep({ kind: "importing", ...e.payload })
    )
      .then((fn) => {
        unlisten = fn
      })
      .catch(() => {})
    return () => unlisten?.()
  }, [step.kind])

  const pickFile = useCallback(async () => {
    setError(null)
    const selected = await open({
      multiple: false,
      filters: [
        {
          name: "VideoPsalm songs (.vpagd, .vpc, .json)",
          extensions: ["vpagd", "vpc", "json"],
        },
      ],
    })
    if (!selected || Array.isArray(selected)) return
    setStep({ kind: "reading" })
    try {
      const preview = await previewSongImport(selected)
      setConfirmed(false)
      setStep({ kind: "preview", path: selected, preview })
    } catch (err) {
      setStep({ kind: "choose" })
      setError(
        `${errorText(err)}\n\nIf this file will not open, in VideoPsalm choose File → Export, save the songs again, and pick the new file here.`
      )
    }
  }, [])

  const startImport = useCallback(async (path: string, preview: ImportPreview) => {
    setStep({ kind: "importing", done: 0, total: preview.total })
    try {
      const report = await runSongImport(path, {
        confirmApply: needsConfirmation(preview),
      })
      setStep({ kind: "report", report })
    } catch (err) {
      setStep({ kind: "preview", path, preview })
      setError(errorText(err))
    }
  }, [])

  const saveReport = useCallback(async (report: ImportReport) => {
    try {
      const path = await save({
        defaultPath: "song-import-report.txt",
        filters: [{ name: "Text", extensions: ["txt"] }],
      })
      if (!path) return
      await writeTextFile(path, formatImportReport(report))
      toast.success("Report saved")
    } catch (err) {
      toast.error(`Could not save the report: ${errorText(err)}`)
    }
  }, [])

  const busy = step.kind === "reading" || step.kind === "importing"

  return (
    <Dialog open onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import songs from VideoPsalm</DialogTitle>
          <DialogDescription>
            Pick the songbook file you exported from VideoPsalm. Nothing is
            changed until you confirm.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <p className="rounded-md border border-red-500/40 bg-red-500/10 p-2 text-xs whitespace-pre-line text-red-300">
            {error}
          </p>
        )}

        {step.kind === "choose" && (
          <DialogFooter>
            <Button onClick={pickFile}>Choose file…</Button>
          </DialogFooter>
        )}

        {step.kind === "reading" && (
          <p className="text-sm text-muted-foreground">Reading the file…</p>
        )}

        {step.kind === "preview" && (
          <>
            <div className="flex flex-col gap-2 text-sm">
              <p className="font-medium">
                {step.preview.total} song{step.preview.total === 1 ? "" : "s"} found
                {step.preview.sampleTitles.length > 0 &&
                  ` (for example: ${step.preview.sampleTitles.join(", ")})`}
              </p>
              <ul className="list-disc pl-5 text-muted-foreground">
                {summarisePreview(step.preview).map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
              {step.preview.issues.length > 0 && (
                <details className="text-xs text-muted-foreground">
                  <summary>Songs that cannot be imported</summary>
                  <ul className="mt-1 list-disc pl-5">
                    {step.preview.issues.map((i, n) => (
                      <li key={n}>
                        {i.sourceName}: {i.message}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {needsConfirmation(step.preview) && (
                <label className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-200">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  <span>{confirmationMessage(step.preview)}</span>
                </label>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={pickFile}>
                Choose a different file
              </Button>
              <Button
                disabled={
                  !canImport(step.preview) ||
                  (needsConfirmation(step.preview) && !confirmed)
                }
                onClick={() => startImport(step.path, step.preview)}
              >
                {needsConfirmation(step.preview)
                  ? "Replace and import"
                  : "Import songs"}
              </Button>
            </DialogFooter>
          </>
        )}

        {step.kind === "importing" && (
          <div className="flex flex-col gap-2 text-sm">
            <p>
              Importing… {step.done} of {step.total}
            </p>
            <progress
              className="h-2 w-full"
              value={step.done}
              max={Math.max(step.total, 1)}
            />
          </div>
        )}

        {step.kind === "report" && (
          <>
            <div className="flex flex-col gap-1 text-sm">
              <p className="font-medium">Import finished</p>
              <p>
                Added {step.report.imported}, updated {step.report.updated},
                already up to date {step.report.skipped}, could not import{" "}
                {step.report.failed}.
              </p>
              {step.report.backupPath && (
                <p className="text-xs break-all text-muted-foreground">
                  Your songs were backed up to: {step.report.backupPath}
                </p>
              )}
              {step.report.possibleDuplicates.length > 0 && (
                <p className="text-xs text-amber-300">
                  You may now have two songs titled:{" "}
                  {step.report.possibleDuplicates.join(", ")}
                </p>
              )}
              {step.report.issues.length > 0 && (
                <ul className="list-disc pl-5 text-xs text-muted-foreground">
                  {step.report.issues.map((i, n) => (
                    <li key={n}>
                      {i.sourceName}: {i.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => saveReport(step.report)}>
                Save report
              </Button>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
