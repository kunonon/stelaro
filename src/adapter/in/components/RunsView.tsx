import { localTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { CronJobRunsSection } from "@/adapter/in/hooks/useCronJobRuns"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { CronRun } from "@/domain/cronjob-runs"
import { elapsedAgo, formatElapsed } from "@/domain/format"
import { ranFor } from "@/domain/overview"

const durationOf = ({ startedAt, finishedAt, result }: CronRun) => {
  if (!startedAt) return ""
  if (finishedAt) return ranFor({ startedAt, finishedAt })
  return result === "Running"
    ? formatElapsed(Date.now() - Date.parse(startedAt))
    : ""
}

// Runs tab of a CronJob. Lists the Jobs remaining in the cluster newest first, and moves from a row
// to the Job's details.
export function RunsView({
  runs,
  notes,
  retention,
  error,
  readAt,
  namespace,
  openRelated,
}: Omit<CronJobRunsSection, "refresh"> & {
  openRelated: OpenRelated
}) {
  const target = (name: string) => ({
    group: "batch",
    kind: "Job",
    namespace,
    name,
  })
  const columns: SectionColumn<CronRun>[] = [
    {
      name: "Job",
      cell: ({ name }) => (
        <div className="min-w-36">
          <RelatedLink target={target(name)} openRelated={openRelated}>
            {name}
          </RelatedLink>
        </div>
      ),
      sortValue: ({ name }) => name,
      wrap: "narrow",
    },
    {
      name: "Started",
      cell: ({ startedAt }) =>
        elapsedAgo(Date.now() - Date.parse(startedAt)) || "—",
      sortValue: ({ startedAt }) => (startedAt ? -Date.parse(startedAt) : null),
    },
    { name: "Duration", cell: (run) => durationOf(run) || "—" },
    { name: "Result", cell: ({ result }) => result },
    {
      name: "Reason",
      cell: ({ reason }) => <div className="min-w-36">{reason || "—"}</div>,
      wrap: "narrow",
    },
    {
      name: "Last exit",
      cell: ({ lastExit }) => <div className="min-w-36">{lastExit}</div>,
      wrap: "narrow",
    },
  ]
  return (
    <div className="flex flex-col gap-2">
      {readAt !== null && (
        <p className="self-end text-xs text-muted-foreground">
          Read at {localTime(new Date(readAt).toISOString())}
        </p>
      )}
      {error && (
        <p role="alert" className="break-words text-destructive">
          {runs ? "Could not refresh runs" : "Cannot list runs"}: {error}
        </p>
      )}
      {!runs && !error && <Loading label="Loading runs…" />}
      {runs &&
        (runs.length > 0 ? (
          <SectionTable
            label="Runs"
            columns={columns}
            rows={runs}
            rowKey={({ key }) => key}
            onRowClick={({ name }) => openRelated(target(name))?.()}
          />
        ) : (
          <p className="text-muted-foreground">No runs in the cluster</p>
        ))}
      <div className="flex flex-col gap-0.5 text-muted-foreground">
        {notes.map((note) => (
          <p key={note} className="break-words">
            {note}
          </p>
        ))}
        <p>{retention}</p>
      </div>
    </div>
  )
}
