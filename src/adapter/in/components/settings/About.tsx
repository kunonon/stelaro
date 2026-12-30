import { useId } from "react"
import { CopyButton } from "@/adapter/in/components/CopyButton"
import { localTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { SettingsSection } from "@/adapter/in/components/settings/SettingsSection"
import type { ReportRead } from "@/adapter/in/hooks/useAbout"
import type { UpdateCheck } from "@/adapter/in/hooks/useUpdateCheck"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { reportLines, reportText } from "@/domain/app-report"
import {
  type LatestRelease,
  RELEASE_HOST,
  RELEASE_REPOSITORY,
} from "@/domain/update"

// The app environment (can be pasted into bug reports) and the update check
export function About({
  read,
  onReload,
  onCopy,
  onShowCrash,
  update,
  onCheck,
  atStartup,
  onAtStartupChange,
  onOpenReleases,
  openError,
}: {
  read: ReportRead
  onReload: () => void
  onCopy: (text: string) => Promise<void>
  onShowCrash: (path: string) => void
  update: UpdateCheck
  onCheck: () => void
  // Whether to check automatically at startup
  atStartup: boolean
  onAtStartupChange: (on: boolean) => void
  onOpenReleases: () => void
  // Why the download page or folder could not be opened. Empty if none.
  openError: string
}) {
  const startupId = useId()
  const startupHintId = useId()
  const crash = read.state === "read" ? read.report.crash : null
  return (
    <SettingsSection title="About">
      <div className="flex flex-col gap-2 rounded-lg border px-4 py-3 text-sm">
        {read.state === "reading" && <Loading label="Reading versions…" />}
        {read.state === "failed" && (
          <div className="flex items-start justify-between gap-4">
            <p role="alert" className="min-w-0 wrap-anywhere text-destructive">
              {`Could not read the versions: ${read.reason}`}
            </p>
            <Button variant="outline" size="sm" onClick={onReload}>
              Retry
            </Button>
          </div>
        )}
        {read.state === "read" && (
          <>
            <div className="flex items-start justify-between gap-4">
              <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                {reportLines(read.report).map(({ label, value }) => (
                  <div key={label} className="contents">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="wrap-anywhere select-text">{value}</dd>
                  </div>
                ))}
              </dl>
              <CopyButton
                label="Copy versions"
                text={reportText(read.report)}
                onCopy={onCopy}
              />
            </div>
            {crash?.state === "unread" && (
              <p className="text-xs wrap-anywhere text-destructive">
                {`Could not read the crash record: ${crash.reason}`}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {crash?.state === "recorded"
                ? "The crash record can contain names of resources that were open. Read it before you share it."
                : "Only crashes in the native part of the app are recorded. A window that froze or was closed by the OS leaves no record."}
            </p>
            {crash?.state === "recorded" && (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => onShowCrash(crash.path)}
              >
                Show in folder
              </Button>
            )}
          </>
        )}
      </div>
      <div className="flex flex-col gap-2 rounded-lg border px-4 py-3">
        <div className="flex items-center justify-between gap-6">
          <div>
            <p className="text-sm font-medium">Updates</p>
            <p className="text-xs text-muted-foreground">
              {`Checking sends one request to ${RELEASE_HOST} for the latest release of ${RELEASE_REPOSITORY}. It contains nothing about you, your clusters, or this version. GitHub sees your IP address. Updates are never installed by the app.`}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={update.state === "checking"}
            focusableWhenDisabled
            onClick={onCheck}
          >
            Check for updates
          </Button>
        </div>
        {update.state === "checking" && (
          <Loading
            className="text-sm"
            label="Asking GitHub for the latest release…"
          />
        )}
        {update.state === "failed" && (
          <p role="alert" className="text-sm wrap-anywhere text-destructive">
            {`Could not check for updates. ${update.reason}`}
          </p>
        )}
        {update.state === "found" && <Release release={update.release} />}
        {(update.state === "found" || update.state === "failed") &&
          update.at !== null && (
            <p className="text-xs text-muted-foreground">
              {`Last checked ${localTime(new Date(update.at).toISOString())}. Checks at app start are at least 24 hours apart.`}
            </p>
          )}
        {(update.state === "found" || update.state === "failed") && (
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            onClick={onOpenReleases}
          >
            Open the releases page
          </Button>
        )}
        <div className="flex items-center justify-between gap-6 border-t pt-3">
          <div>
            <label htmlFor={startupId} className="text-sm font-medium">
              Check for updates when the app starts
            </label>
            <p id={startupHintId} className="text-xs text-muted-foreground">
              {`Sends the same request to ${RELEASE_HOST} by itself when the app starts, at most once every 24 hours, so GitHub sees your IP address each time. A newer version is marked on the Global Settings button. While this is off, nothing is sent until you press Check for updates. Applies from the next start.`}
            </p>
          </div>
          <Checkbox
            id={startupId}
            aria-describedby={startupHintId}
            checked={atStartup}
            onChange={(event) => onAtStartupChange(event.target.checked)}
          />
        </div>
      </div>
      {openError && (
        <p role="alert" className="text-sm wrap-anywhere text-destructive">
          {`Could not open it: ${openError}`}
        </p>
      )}
    </SettingsSection>
  )
}

const ORDER_TEXT: Record<LatestRelease["order"], (tag: string) => string> = {
  newer: (tag) => `${tag} is available.`,
  equal: (tag) => `This is the latest published release (${tag}).`,
  older: (tag) =>
    `This version is newer than the latest published release (${tag}).`,
  unknown: (tag) =>
    `The latest published release is ${tag}. It could not be compared with this version.`,
}

function Release({
  release: { tag, publishedAt, notes, order },
}: {
  release: LatestRelease
}) {
  return (
    <>
      <p role="status" className="text-sm wrap-anywhere">
        {ORDER_TEXT[order](tag)}
        {publishedAt && ` Published ${publishedAt.slice(0, 10)}.`}
      </p>
      {/* Release notes are shown as written, not parsed as Markdown or HTML */}
      {notes && (order === "newer" || order === "unknown") && (
        <section
          aria-label="Release notes"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: allows scrolling with keys
          tabIndex={0}
          className="max-h-60 overflow-auto rounded-md border p-2 text-xs whitespace-pre-wrap wrap-anywhere select-text"
        >
          {notes}
        </section>
      )}
    </>
  )
}
