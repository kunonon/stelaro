import { useId, useState } from "react"
import { daySeconds } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { JobAttemptsSection } from "@/adapter/in/hooks/useJobAttempts"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { elapsedAgo, formatElapsed } from "@/domain/format"
import { type Attempt, exitText } from "@/domain/job-attempts"
import { ranFor } from "@/domain/overview"
import { POD_KIND } from "@/domain/resource"

export interface AttemptsSectionProps
  extends Omit<JobAttemptsSection, "refresh"> {
  // Why the Pod list could not be read. Previously read rows remain.
  error: string
  onRetry: () => void
  openRelated: OpenRelated
  // Selects that Pod and container and opens the Logs tab. If container is empty, the selected
  // container is kept.
  onOpenLogs: (pod: string, container: string, previous: boolean) => void
}

const sinceMs = (at: string) => Date.now() - Date.parse(at)
// Show end times down to seconds so that before and after a failure can be compared
const endedAt = (at: string) => daySeconds(Date.parse(at), Date.now())

const durationOf = ({ startedAt, finishedAt, pod }: Attempt) => {
  if (!startedAt) return ""
  if (finishedAt) return ranFor({ startedAt, finishedAt })
  return pod && !pod.finished ? formatElapsed(sinceMs(startedAt)) : ""
}

function columnsOf({
  placed,
  openRelated,
  onOpenLogs,
}: {
  placed: boolean
  openRelated: OpenRelated
  onOpenLogs: AttemptsSectionProps["onOpenLogs"]
}): SectionColumn<Attempt>[] {
  return [
    ...(placed
      ? [
          {
            name: "Index",
            cell: ({ place }: Attempt) => place || "—",
            sortValue: ({ place }: Attempt) => place,
          },
        ]
      : []),
    {
      name: "Pod",
      cell: ({ pod }) =>
        pod ? (
          <div className="min-w-36">
            <RelatedLink
              target={{
                group: POD_KIND.group,
                kind: POD_KIND.kind,
                namespace: pod.row.namespace,
                name: pod.row.name,
              }}
              openRelated={openRelated}
            >
              {pod.row.name}
            </RelatedLink>
            <div className="text-muted-foreground">{pod.node || "No node"}</div>
          </div>
        ) : (
          <span className="text-muted-foreground">Pod is gone</span>
        ),
      sortValue: ({ pod }) => pod?.row.name ?? null,
      wrap: "narrow",
    },
    {
      name: "Result",
      cell: ({ status, failure, earliest }) => (
        <div className="min-w-40">
          <div>
            {status}
            {earliest && (
              <span className="ml-1.5 font-medium text-destructive">
                Earliest failure
              </span>
            )}
          </div>
          {failure && (
            <div className="text-muted-foreground">
              {exitText(failure)}
              {/* The time that determined the order and the mark. The Pod's end (the Duration
                  column) can be delayed by other containers ending. */}
              {failure.finishedAt && ` at ${endedAt(failure.finishedAt)}`}
              {failure.previous && ", previous run"}
            </div>
          )}
        </div>
      ),
      wrap: "narrow",
    },
    {
      name: "Started",
      cell: ({ startedAt }) => elapsedAgo(sinceMs(startedAt)) || "—",
      sortValue: ({ startedAt }) => (startedAt ? -Date.parse(startedAt) : null),
    },
    {
      name: "Duration",
      cell: (row) => (
        <>
          <div>{durationOf(row) || "—"}</div>
          {row.finishedAt && (
            <div className="whitespace-nowrap text-muted-foreground">
              ended {endedAt(row.finishedAt)}
            </div>
          )}
        </>
      ),
    },
    {
      name: "Restarts",
      cell: ({ pod }) => pod?.restarts ?? "—",
      sortValue: ({ pod }) => pod?.restarts ?? null,
    },
    {
      name: "Logs",
      cell: ({ pod, failure }) =>
        pod && (
          <JumpButton
            aria-label={`Logs of ${pod.row.name}`}
            onClick={() =>
              onOpenLogs(
                pod.row.name,
                failure?.container ?? "",
                failure?.previous ?? false,
              )
            }
          >
            Logs
          </JumpButton>
        ),
    },
  ]
}

// The per-Pod attempts of a Job, JobSet or PyTorchJob. Shown instead of the owned Pod table.
export function AttemptsSection({
  attempts,
  error,
  onRetry,
  openRelated,
  onOpenLogs,
}: AttemptsSectionProps) {
  const [failedOnly, setFailedOnly] = useState(false)
  const filterId = useId()
  const failed = attempts?.failed
  const indexes = failed?.indexes
  const rows =
    attempts && failedOnly && indexes?.size
      ? attempts.rows.filter(
          ({ index }) => index !== null && indexes.has(index),
        )
      : attempts?.rows
  const deadline = attempts?.deadline ?? null
  const left = deadline === null ? 0 : deadline - Date.now()
  return (
    <OverviewSection
      id="attempts"
      title="Attempts"
      count={
        attempts
          ? `${attempts.rows.length.toLocaleString("en-US")}${attempts.truncated || attempts.dropped > 0 ? "+" : ""}`
          : ""
      }
      // The reason is shown inside. Even when closed, the heading keeps saying it could not be
      // read.
      problem={
        error ? (attempts ? "Could not refresh" : "Could not read") : undefined
      }
      initiallyOpen
    >
      {error && (
        <div className="mb-1.5 flex items-center gap-3">
          <p role="alert" className="min-w-0 break-words text-destructive">
            {attempts ? "Could not refresh pods" : "Cannot list pods"}: {error}
          </p>
          {!attempts && (
            <Button
              variant="outline"
              size="sm"
              onClick={(event) => {
                // Reloading removes this button together with the reason, so move focus to the
                // heading first
                event.currentTarget
                  .closest("section")
                  ?.querySelector<HTMLElement>("h3 button")
                  ?.focus()
                onRetry()
              }}
            >
              Retry
            </Button>
          )}
        </div>
      )}
      {!attempts && !error && <Loading label="Loading pods…" />}
      {attempts && (
        <>
          <div className="mb-1.5 flex flex-col gap-0.5">
            {attempts.summary.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {deadline !== null && (
              <p>
                {left > 0
                  ? `Stops in ${formatElapsed(left)} (activeDeadlineSeconds)`
                  : `Deadline passed ${formatElapsed(-left)} ago (activeDeadlineSeconds)`}
              </p>
            )}
            {failed?.line && <p className="break-words">{failed.line}</p>}
          </div>
          {indexes && indexes.size > 0 && (
            <label
              htmlFor={filterId}
              className="mb-1.5 flex w-fit items-center gap-2"
            >
              <Checkbox
                id={filterId}
                checked={failedOnly}
                onChange={() => setFailedOnly(!failedOnly)}
              />
              Failed indexes only
            </label>
          )}
          {rows && rows.length > 0 ? (
            <SectionTable
              label="Attempts"
              columns={columnsOf({
                placed: attempts.placed,
                openRelated,
                onOpenLogs,
              })}
              rows={rows}
              rowKey={({ key }) => key}
            />
          ) : (
            <p className="text-muted-foreground">No pods</p>
          )}
          <div className="mt-1.5 flex flex-col gap-0.5 text-muted-foreground">
            {attempts.dropped > 0 && (
              <p>
                {attempts.dropped.toLocaleString("en-US")}{" "}
                {attempts.dropped === 1 ? "row is" : "rows are"} not shown.
              </p>
            )}
            {attempts.notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
        </>
      )}
    </OverviewSection>
  )
}
