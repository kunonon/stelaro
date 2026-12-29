import { useId } from "react"
import { localTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { RecentWritesValue } from "@/adapter/in/hooks/useRecentWrites"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { errorText } from "@/domain/error-text"
import { ownedFields } from "@/domain/managed-fields"
import { unreadNote } from "@/domain/read-note"
import { PERIODS, type Period, type RecentWrite } from "@/domain/recent-writes"
import { LIST_LIMIT } from "@/domain/resource"

const PERIOD_LABELS: Record<Period, string> = {
  hour: "1 hour",
  day: "24 hours",
  week: "7 days",
  all: "All",
}

const count = (value: number) => value.toLocaleString("en-US")

// "Recent writes" of a Namespace. Lists the most recently written resources newest first; opening a
// row shows only the field names.
export function RecentWrites({
  openRelated,
  ...view
}: RecentWritesValue & { openRelated: OpenRelated }) {
  const periodId = useId()
  const { reading } = view
  // When some could not be read, do not assert that there are none.
  const partial =
    view.failures.length > 0 ||
    view.capped.length > 0 ||
    view.failedGroups.length > 0 ||
    view.untimed > 0
  const columns: SectionColumn<RecentWrite>[] = [
    {
      name: "Written",
      cell: ({ at }) => localTime(at),
      sortValue: ({ time }) => time,
    },
    {
      name: "Kind",
      cell: ({ kind }) => kind.kind,
      sortValue: ({ kind }) => kind.kind,
    },
    {
      name: "Name",
      cell: ({ name }) => name,
      sortValue: ({ name }) => name,
      wrap: "wide",
    },
    {
      name: "Manager",
      cell: ({ manager }) => (
        <div className="min-w-44">{manager || "Unknown"}</div>
      ),
      sortValue: ({ manager }) => manager,
      wrap: "narrow",
    },
  ]
  const notes = [
    "Each resource is listed once, at its last write. Deleted resources and earlier changes are not shown.",
    "Events, Leases, EndpointSlices, Endpoints, and writes through subresources such as status and scale are not listed.",
    ...(view.includeSecrets ? ["Secrets are not read."] : []),
    ...(view.found > view.rows.length
      ? [
          `Showing the newest ${count(view.rows.length)} of ${count(view.found)}.`,
        ]
      : []),
    ...(view.untimed > 0
      ? [
          `${count(view.untimed)} ${view.untimed === 1 ? "resource has" : "resources have"} no record of writes and ${view.untimed === 1 ? "is" : "are"} not listed.`,
        ]
      : []),
    ...(view.capped.length > 0
      ? [
          `Only the first ${count(LIST_LIMIT)} of these were read: ${view.capped.join(", ")}.`,
        ]
      : []),
    ...(view.failedGroups.length > 0
      ? [
          `Kinds in these API groups could not be listed: ${view.failedGroups.join(", ")}.`,
        ]
      : []),
  ]
  return (
    <div className="flex flex-col gap-2 text-sm">
      {view.kindsError && (
        <p role="alert" className="break-words text-destructive">
          {errorText(view.kindsError)}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <label htmlFor={periodId} className="text-muted-foreground">
          Period
        </label>
        <NativeSelect
          id={periodId}
          size="sm"
          value={view.period}
          onChange={(event) => view.setPeriod(event.target.value as Period)}
        >
          {(Object.keys(PERIODS) as Period[]).map((period) => (
            <NativeSelectOption key={period} value={period}>
              {PERIOD_LABELS[period]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {view.includeSecrets && (
          <JumpButton onClick={view.includeSecrets}>Include Secrets</JumpButton>
        )}
        {reading ? (
          <>
            <Loading label="Reading kinds…" />
            {/* Do not announce each time one kind is read. */}
            {view.total > 0 && (
              <span aria-hidden="true" className="text-muted-foreground">
                {view.done} of {view.total}
              </span>
            )}
          </>
        ) : (
          view.readAt !== null && (
            <span className="text-muted-foreground">
              Read at {localTime(new Date(view.readAt).toISOString())}
            </span>
          )
        )}
      </div>
      {notes.map((note) => (
        <p key={note} className="break-words text-muted-foreground">
          {note}
        </p>
      ))}
      {view.failures.length > 0 && (
        <ul className="break-words text-destructive">
          {view.failures.map(({ labels, reason }) => (
            <li key={reason}>{unreadNote(labels.join(", "), reason)}</li>
          ))}
        </ul>
      )}
      {view.rows.length === 0 ? (
        !reading &&
        view.complete &&
        view.readAt !== null && (
          <p>
            {partial
              ? "No writes in this period in what was read"
              : "No writes in this period"}
          </p>
        )
      ) : (
        <div>
          <SectionTable
            label="Recent writes"
            columns={columns}
            rows={view.rows}
            rowKey={({ key }) => key}
            detail={(write) => (
              <>
                <p>
                  <RelatedLink
                    target={{
                      group: write.kind.group,
                      kind: write.kind.kind,
                      namespace: view.namespace,
                      name: write.name,
                    }}
                    openRelated={openRelated}
                  >
                    {`${write.kind.kind}/${write.name}`}
                  </RelatedLink>
                </p>
                <p className="text-muted-foreground">
                  Fields held by {write.manager || "Unknown"}:
                </p>
                <ul className="break-all">
                  {ownedFields(write).map((field) => (
                    <li key={field}>{field}</li>
                  ))}
                </ul>
              </>
            )}
          />
        </div>
      )}
    </div>
  )
}
