import { lazy, Suspense, useEffect, useId, useRef } from "react"

import { TabClusterMark } from "@/adapter/in/components/ClusterMark"

import { ForecastList } from "@/adapter/in/components/ForecastList"
import { Loading } from "@/adapter/in/components/Loading"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import type { ReviewView } from "@/adapter/in/hooks/useManifestEditor"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { LockIcon } from "@/adapter/in/ui/icons"
import { Input } from "@/adapter/in/ui/input"
import type { Forecast, ManifestForecasts } from "@/domain/forecast"
import { plural } from "@/domain/plural"
import type { ColorScheme } from "@/domain/settings"

// Not loaded until opened. This is also so that tests that replace the editor do not load the diff
// component (Monaco).
const DiffViewer = lazy(() => import("@/adapter/in/ui/diff-viewer"))

const BEFORE = "Current version"
const AFTER = "After saving"

// Review before saving. Lists the diff between the current version and the state after saving,
// fields changed by the API server, warnings, and what saving will cause.
export function ManifestReview({
  review,
  forecasts,
  reverts,
  readOnly,
  saving,
  colorScheme,
  onBack,
  onSave,
}: {
  review: ReviewView
  forecasts: ManifestForecasts | null
  // That a manager may revert the change. Shown for kinds without forecasts too.
  reverts: Forecast[]
  // Even if switched to readonly midway, keep the diff and disable only Save.
  readOnly: boolean
  saving: boolean
  colorScheme: ColorScheme
  onBack: () => void
  onSave: () => void
}) {
  const { checked, content, warnings, reason } = review
  const id = useId()
  const total = content.changes.length
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), [])
  const effects =
    total > 0
      ? [...reverts, ...(forecasts?.state === "ready" ? forecasts.items : [])]
      : []
  const notes = [
    ...(!checked
      ? [
          "Not checked by the API server. It may reject this manifest, change values or ignore some of these changes.",
        ]
      : []),
    ...content.notes,
  ]
  return (
    // When height is short, keep the diff at minimum height and scroll the whole vertically.
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      <div className="flex flex-wrap items-center justify-end gap-2 border-b px-3 py-1.5">
        <h3
          ref={title}
          tabIndex={-1}
          className="mr-auto text-sm font-medium outline-none"
        >
          {total === 0 ? "No changes" : `${plural(total, "field")} changed`}
        </h3>
        {/* It is optional, so Enter does not save. */}
        {reason && (
          <div className="flex min-w-0 items-center gap-2">
            <label htmlFor={`${id}-reason`} className="shrink-0 text-xs">
              Reason for change (optional)
            </label>
            <Input
              id={`${id}-reason`}
              aria-describedby={`${id}-reason-note ${id}-reason-existing`}
              className="h-7 w-64"
              value={reason.value}
              disabled={saving}
              autoComplete="off"
              onChange={(event) => reason.onChange(event.currentTarget.value)}
            />
          </div>
        )}
        <Button variant="outline" size="sm" disabled={saving} onClick={onBack}>
          Back to editing
        </Button>
        <TabClusterMark />
        <ReadOnlyHint readOnly={readOnly}>
          <Button
            size="sm"
            disabled={readOnly || saving || total === 0}
            focusableWhenDisabled={readOnly || saving}
            onClick={onSave}
          >
            {readOnly && <LockIcon />}
            {saving ? "Saving…" : "Save"}
          </Button>
        </ReadOnlyHint>
      </div>
      {reason && (
        <div className="space-y-1 border-b px-3 py-1.5 text-xs">
          <p id={`${id}-reason-note`} className="text-muted-foreground">
            {reason.note}
          </p>
          {reason.existing && (
            <>
              <p id={`${id}-reason-existing`} className="wrap-anywhere">
                {reason.removeExisting
                  ? `The new revision has no reason. The existing one is removed: "${reason.existing}"`
                  : `If you leave this empty, the new revision keeps the existing reason: "${reason.existing}"`}
              </p>
              <label
                htmlFor={`${id}-remove`}
                className="flex w-fit items-center gap-2"
              >
                <Checkbox
                  id={`${id}-remove`}
                  checked={reason.removeExisting}
                  disabled={saving}
                  onChange={(event) =>
                    reason.onRemoveExisting(event.currentTarget.checked)
                  }
                />
                Remove the existing reason
              </label>
            </>
          )}
        </div>
      )}
      {notes.map((note) => (
        <p key={note} className="border-b px-3 py-1.5 text-sm">
          {note}
        </p>
      ))}
      {total === 0 ? (
        <p className="min-h-0 flex-1 px-3 py-2 text-sm">
          This manifest makes no changes to the resource.
        </p>
      ) : (
        <>
          {/* Shows which version it is with the same symbols as the diff line marks. Readable in
              one column or side by side. */}
          <p className="flex gap-4 border-b px-3 py-1 font-mono text-xs">
            <span>- {BEFORE}</span>
            <span>+ {AFTER}</span>
          </p>
          <Suspense
            fallback={
              <Loading
                className="min-h-24 flex-1 p-3 text-sm"
                label="Loading the diff…"
              />
            }
          >
            <DiffViewer
              className="min-h-24 flex-1"
              original={content.before}
              modified={content.after}
              originalLabel={BEFORE}
              modifiedLabel={AFTER}
              colorScheme={colorScheme}
            />
          </Suspense>
        </>
      )}
      {(warnings.length > 0 ||
        effects.length > 0 ||
        content.serverChanges.length > 0) && (
        <section
          aria-label="Review details"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region with no focusable element inside cannot be read through by keyboard alone (WKWebView)
          tabIndex={0}
          // Keep it under half to leave room for the diff.
          className="max-h-2/5 shrink-0 space-y-2 overflow-auto border-t px-3 py-1.5 text-xs outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {warnings.length > 0 && (
            <ul aria-label="Warnings from the server" className="text-warning">
              {warnings.map((warning, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: warnings with the same text can appear, and the lines hold no state
                <li key={index} className="wrap-anywhere">
                  Warning from the server: {warning}
                </li>
              ))}
            </ul>
          )}
          {effects.length > 0 && (
            <div>
              <h4 className="font-medium">If you save</h4>
              <ForecastList items={effects} />
            </div>
          )}
          {content.serverChanges.length > 0 && (
            <div>
              <h4 className="font-medium">Changed by the API server</h4>
              <ul aria-label="Changed by the API server">
                {content.serverChanges.map(({ label, text }) => (
                  <li key={label} className="wrap-anywhere">
                    <span className="font-mono">{label}</span>: {text}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
