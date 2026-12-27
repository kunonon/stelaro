import { useId, useState } from "react"
import { ForecastList } from "@/adapter/in/components/ForecastList"
import { listedProblems } from "@/adapter/in/components/manifest-failure"
import type {
  ManifestFailure,
  SchemaNote,
} from "@/adapter/in/hooks/useManifestEditor"
import { Button } from "@/adapter/in/ui/button"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"
import { forecastSummary, type ManifestForecasts } from "@/domain/forecast"
import type { ManifestProblem } from "@/domain/manifest"
import { plural } from "@/domain/plural"

const SEVERITY_CLASS = {
  error: "text-destructive",
  warning: "text-warning",
  info: "text-muted-foreground",
}

// Make it readable which lines block saving without relying on color alone. The words match the
// count summary above.
const SEVERITY_LABEL = {
  error: "Error",
  warning: "Warning",
  info: "Hint",
}

interface Finding {
  className: string
  // "Error" or "Error from the server". The location and message follow.
  label: string
  message: string
  // Location in the text. null if it cannot be determined.
  at: ManifestProblem | null
}

// Below the editor. Keeps the Tab key guidance, the one line about what saving will cause, and the
// findings list within 128px together. Pressing the forecast line swaps the list area for the
// forecast content.
export function ManifestFindings({
  problems,
  failure,
  savedWarnings,
  forecasts,
  verb,
  preview,
  summaryId,
  schemaNote,
  onLeave,
  onGoTo,
}: {
  problems: ManifestProblem[]
  // Reason the check or save was rejected. Lists reasons per field.
  failure: ManifestFailure | null
  // API server warnings on a successful save.
  savedWarnings: string[]
  // null for unsupported kinds.
  forecasts: ManifestForecasts | null
  // Opening of the forecast line (If you save, If you create).
  verb: "save" | "create"
  // Forecast read on request. When runs advances, open the forecast and announce status.
  preview: { runs: number; status: string } | null
  // id of the forecast line. Used for the save button description.
  summaryId: string
  // Reason it cannot be checked against the cluster's definition.
  schemaNote: SchemaNote | null
  // When the pressed button disappears, move focus to the text.
  onLeave: () => void
  onGoTo: (line: number, column: number) => void
}) {
  const panel = useId()
  const [opened, setOpened] = useState(false)
  // When rejection reasons arrive, switch to the reason list even if the forecast is open.
  const reasons = failure?.problems
  const [shownReasons, setShownReasons] = useState(reasons)
  if (reasons !== shownReasons) {
    setShownReasons(reasons)
    if (reasons && reasons.length > 0) setOpened(false)
  }
  const runs = preview?.runs ?? 0
  const [shownRuns, setShownRuns] = useState(runs)
  if (runs !== shownRuns) {
    setShownRuns(runs)
    setOpened(true)
  }
  const items = forecasts?.state === "ready" ? forecasts.items : []
  // When the content becomes empty (reverted, or an error was written), go back to the findings
  // list.
  const showsForecast = opened && items.length > 0
  const warns = items.some((item) => item.tone === "warning")
  const findings: Finding[] = [
    ...listedProblems(failure).map(({ text, problem }) => ({
      className: failure?.stale ? "text-muted-foreground" : "text-destructive",
      label: "Error from the server",
      message: text,
      // After the text changes, lines may have shifted.
      at: failure?.stale ? null : problem,
    })),
    ...savedWarnings.map((message) => ({
      className: "text-warning",
      label: "Warning from the server",
      message,
      at: null,
    })),
    ...problems.map((problem) => ({
      className: SEVERITY_CLASS[problem.severity],
      label: SEVERITY_LABEL[problem.severity],
      message: problem.message,
      at: problem,
    })),
  ]
  return (
    <div className="flex max-h-32 shrink-0 flex-col border-t text-xs">
      {/* Monaco's toggle key (toggleTabFocusMode.js), because Tab is used for indentation and
          the keyboard alone cannot leave the editor. */}
      <p className="shrink-0 px-3 py-1 text-muted-foreground">
        Press Ctrl+M (Ctrl+Shift+M on macOS) to switch Tab between indenting and
        moving focus.
      </p>
      {/* Always render the container so that the arrival of a requested forecast is announced. */}
      <p role="status" className="sr-only">
        {preview?.status}
      </p>
      {forecasts && (
        <Button
          variant="ghost"
          size="xs"
          // While there is no content, pressing would swap nothing.
          disabled={items.length === 0}
          focusableWhenDisabled
          aria-expanded={showsForecast}
          aria-controls={showsForecast ? panel : undefined}
          className={`w-full shrink-0 justify-start rounded-none border-0 border-t border-border px-3 font-normal disabled:opacity-100 aria-disabled:opacity-100 ${
            items.length === 0
              ? "text-muted-foreground"
              : warns
                ? "text-warning"
                : ""
          }`}
          onClick={() => setOpened(!showsForecast)}
        >
          <span id={summaryId}>{forecastSummary(forecasts, verb)}</span>
          {items.length > 0 && (
            <ChevronDownIcon
              className={`transition-transform motion-reduce:transition-none ${showsForecast ? "rotate-180" : ""}`}
            />
          )}
        </Button>
      )}
      {showsForecast ? (
        <section
          id={panel}
          aria-label={`If you ${verb}`}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region with no focusable element inside cannot be read through by keyboard alone (WKWebView)
          tabIndex={0}
          className="min-h-0 overflow-auto border-t px-3 py-1.5 outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ForecastList items={items} />
        </section>
      ) : (
        findings.length > 0 && (
          <div className="flex min-h-0 flex-col border-t">
            {savedWarnings.length > 0 && (
              // The announcement is done by ManifestEditor's role="status".
              <p aria-hidden="true" className="shrink-0 px-3 pt-1.5">
                Saved with {plural(savedWarnings.length, "warning")} from the
                API server
              </p>
            )}
            <ul
              aria-label="Problems"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region with no focusable element inside cannot be read through by keyboard alone (WKWebView)
              tabIndex={0}
              className="min-h-0 overflow-auto px-3 py-1.5 outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {findings.map(({ className, label, message, at }, index) => (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: warnings with the same text can appear, and the lines hold no state
                  key={index}
                  className={className}
                >
                  {at ? (
                    <Button
                      variant="link"
                      size="text"
                      className="text-xs text-inherit"
                      onClick={() => onGoTo(at.startLine, at.startColumn)}
                    >
                      {`${label} at Ln ${at.startLine}, Col ${at.startColumn}: ${message}`}
                    </Button>
                  ) : (
                    `${label}: ${message}`
                  )}
                </li>
              ))}
            </ul>
          </div>
        )
      )}
      {/* Placed outside the list so that it is not hidden even when the list is long. */}
      <div
        className={
          schemaNote
            ? "flex shrink-0 items-start gap-2 border-t px-3 py-1 text-muted-foreground"
            : undefined
        }
      >
        {/* Always render the container so that reasons arriving later are announced. */}
        <div role="status" className="min-w-0">
          {schemaNote && (
            // Leave room for the list even with a long reason.
            <p
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region with no focusable element inside cannot be read through by keyboard alone (WKWebView)
              tabIndex={0}
              className="max-h-8 overflow-auto wrap-anywhere outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {schemaNote.text}
            </p>
          )}
        </div>
        {schemaNote?.onRetry && (
          <Button
            variant="link"
            size="text"
            className="shrink-0 text-xs"
            onClick={() => {
              schemaNote.onRetry?.()
              onLeave()
            }}
          >
            Try again
          </Button>
        )}
      </div>
    </div>
  )
}
