/** Drafts and prereleases are never returned here, only published releases. */
const LATEST_RELEASE =
  "https://api.github.com/repos/stevesdiary/rhemacast/releases/latest"
const TIMEOUT_MS = 15_000

export interface AppUpdate {
  version: string
  /** The installer for this computer, or the release page if there is none. */
  url: string
  /** What to do with the download on this computer. */
  steps: string
}

interface Release {
  tag_name: string
  html_url: string
  assets: { name: string; browser_download_url: string }[]
}

/** Whether version `a` is newer than `b`. Compares numbers, so 0.3.10 > 0.3.9. */
export function isNewer(a: string, b: string): boolean {
  const parts = (version: string) =>
    version.replace(/^v/, "").split(".").map(Number)
  const [left, right] = [parts(a), parts(b)]
  if ([...left, ...right].some(Number.isNaN)) return false
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return false
}

/** The stable file names that build-release.yml gives the installers. */
function installerName(userAgent: string): string | null {
  if (userAgent.includes("Windows")) return "Rhema-windows-x64-setup.exe"
  if (userAgent.includes("Mac")) return "Rhema-macos-arm64.dmg"
  // Linux has several packages, so let people choose on the release page.
  return null
}

function installSteps(userAgent: string): string {
  if (userAgent.includes("Windows"))
    return "Download it, close Rhema Pro, then run the installer."
  // Releases are not signed by Apple, so macOS stops the first launch.
  if (userAgent.includes("Mac"))
    return "Download it, close Rhema Pro, then drag the new one into Applications. If macOS won't open it, click Done, then Open Anyway in System Settings > Privacy & Security."
  return "Download it, close Rhema Pro, then install the new version."
}

/** The published release, if it is newer than `current`. Throws when offline. */
export async function findUpdate(
  current: string,
  userAgent = navigator.userAgent
): Promise<AppUpdate | null> {
  const response = await fetch(LATEST_RELEASE, {
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
  const release = (await response.json()) as Release
  if (!isNewer(release.tag_name, current)) return null

  const name = installerName(userAgent)
  const installer = release.assets.find((asset) => asset.name === name)
  return {
    version: release.tag_name.replace(/^v/, ""),
    url: installer?.browser_download_url ?? release.html_url,
    steps: installSteps(userAgent),
  }
}
