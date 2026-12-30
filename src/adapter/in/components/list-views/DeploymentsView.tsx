import { dayTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import { gapsNote } from "@/adapter/in/components/scope-notes"
import type { DeploymentsViewValue } from "@/adapter/in/hooks/useDeploymentsView"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { type Deployment, revisionTexts } from "@/domain/argo-cd"
import { errorText } from "@/domain/error-text"
import { asOfNote, cappedNote } from "@/domain/read-note"

// Maximum number of rows drawn in the table. The excess is not shown, and this is stated.
const ROW_CAP = 1000

const OUTCOMES: Record<Deployment["outcome"], string> = {
  synced: "Synced",
  failed: "Failed",
  running: "Running",
}

const at = (time: string) =>
  time ? dayTime(Date.parse(time), Date.now()) : "Unknown"

// "Deployments" of the Application list. Lists the deployment history of all Applications, newest
// first.
export function DeploymentsView(view: DeploymentsViewValue) {
  const { rows, readAt, error, truncated, gaps, openRelated } = view
  const columns: SectionColumn<Deployment>[] = [
    {
      name: "Time",
      cell: ({ time, limit }) => (
        <>
          {at(time)}
          {limit !== null && (
            <div className="text-xs text-muted-foreground">
              Older history is not kept (limit {limit})
            </div>
          )}
        </>
      ),
    },
    {
      name: "Application",
      cell: ({ namespace, name }) => (
        <>
          <RelatedLink
            target={{
              group: "argoproj.io",
              kind: "Application",
              namespace,
              name,
            }}
            openRelated={openRelated}
          >
            {name}
          </RelatedLink>
          <div className="text-muted-foreground">{namespace}</div>
        </>
      ),
      sortValue: ({ name }) => name,
      wrap: "wide",
    },
    {
      name: "Destination",
      cell: ({ destination }) => destination,
      sortValue: ({ destination }) => destination,
      wrap: "narrow",
    },
    {
      name: "Revision",
      cell: ({ revisions }) => revisionTexts(revisions).join(", "),
    },
    { name: "Started by", cell: ({ startedBy }) => startedBy },
    {
      name: "Result",
      // Do not convey meaning by color alone: show text, and add a mark to failed and running ones
      cell: ({ outcome }) => (
        <span className="inline-flex items-center gap-1.5">
          {outcome !== "synced" && (
            <StatusDot
              tone={outcome === "failed" ? "failing" : "progressing"}
            />
          )}
          {OUTCOMES[outcome]}
        </span>
      ),
      sortValue: ({ outcome }) => OUTCOMES[outcome],
    },
  ]
  const unread = gapsNote("applications", gaps)
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3">
      {error && (
        <p role="alert" className="pb-2 text-sm break-words text-destructive">
          {errorText(error)}
        </p>
      )}
      {!error && !rows && (
        <p className="text-sm">
          <Loading label="Reading deployment history…" />
        </p>
      )}
      {/* It is not re-read over time, so show what point in time it is from */}
      {readAt !== null && (
        <p className="pb-2 text-sm text-muted-foreground">
          {asOfNote(dayTime(readAt, Date.now()))}
        </p>
      )}
      {truncated && (
        <p className="pb-2 text-sm text-muted-foreground">
          {cappedNote("applications")}
        </p>
      )}
      {unread && (
        <p className="pb-2 text-sm break-words text-warning">{unread.text}</p>
      )}
      {rows && (
        <p className="pb-2 text-sm text-muted-foreground">
          Only successful full syncs are recorded. For failed and running
          operations, only the latest one of each application is shown.
        </p>
      )}
      {rows && rows.length > ROW_CAP && (
        <p className="pb-2 text-sm text-muted-foreground">
          Showing the newest {ROW_CAP.toLocaleString("en-US")} of{" "}
          {rows.length.toLocaleString("en-US")} deployments.
        </p>
      )}
      {rows?.length === 0 && !truncated && gaps.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {view.narrowed
            ? "No deployments match the search"
            : "No deployment history"}
        </p>
      )}
      {rows && rows.length > 0 && (
        <SectionTable
          label="Deployments"
          columns={columns}
          rows={rows.slice(0, ROW_CAP)}
          rowKey={(row) => row.key}
        />
      )}
    </div>
  )
}
