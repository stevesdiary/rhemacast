import { useEffect, useState } from "react"
import { getVersion } from "@tauri-apps/api/app"
import { DownloadIcon, LoaderCircleIcon, RefreshCwIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { findUpdate, type AppUpdate } from "@/lib/app-updates"
import { downloadUpdate } from "@/lib/update-notice"

type Check = "idle" | "checking" | "current" | "failed" | AppUpdate

const messages = {
  idle: "See if a newer version is out",
  checking: "Checking…",
  current: "You have the latest version",
  failed: "Could not check. Is this computer online?",
}

export function UpdateRow() {
  const [version, setVersion] = useState("")
  const [check, setCheck] = useState<Check>("idle")

  useEffect(() => {
    void getVersion()
      .then(setVersion)
      .catch(() => {})
  }, [])

  const handleCheck = async () => {
    setCheck("checking")
    try {
      setCheck((await findUpdate(await getVersion())) ?? "current")
    } catch {
      setCheck("failed")
    }
  }

  const update = typeof check === "object" ? check : null

  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex items-center gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
          <RefreshCwIcon className="size-4 text-primary" />
        </div>
        <div>
          <p className="text-sm font-medium">Rhema Pro {version}</p>
          <p role="status" className="text-xs text-muted-foreground">
            {typeof check === "object"
              ? `Version ${check.version} is available. Download it, close Rhema Pro, then run the installer.`
              : messages[check]}
          </p>
        </div>
      </div>
      {update ? (
        <Button size="sm" onClick={() => void downloadUpdate(update)}>
          <DownloadIcon className="mr-1.5 size-3.5" />
          Download
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          disabled={check === "checking"}
          onClick={() => void handleCheck()}
        >
          {check === "checking" && (
            <LoaderCircleIcon className="mr-1.5 size-3.5 animate-spin" />
          )}
          Check for updates
        </Button>
      )}
    </div>
  )
}
