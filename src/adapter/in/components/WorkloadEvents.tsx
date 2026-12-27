import { useId, useMemo } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { WorkloadEventsSection } from "@/adapter/in/hooks/useWorkloadEvents"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  VirtualTableBody,
} from "@/adapter/in/ui/table"
import { errorText } from "@/domain/error-text"
import {
  LAST_CHANGE_NOTE,
  type TimelineRow,
  unmatchedNote,
} from "@/domain/workload-events"

const COLUMNS: { name: string; value: (row: TimelineRow) => string }[] = [
  { name: "Last Seen", value: (row) => row.lastSeen },
  { name: "Type", value: (row) => row.type },
  { name: "Reason", value: (row) => row.reason },
  { name: "Object", value: (row) => row.object },
  { name: "Message", value: (row) => row.message },
]

// The Events tab of a workload. Events of the object and its owned resources, plus last termination
// and Condition rows, in one table.
export function WorkloadEvents({
  events: { rows, notes, selfNotes, unmatched, error },
  owned,
  onOwnedChange,
  openRelated,
}: {
  events: WorkloadEventsSection
  // Whether to include those of owned resources
  owned: boolean
  onOwnedChange: (owned: boolean) => void
  openRelated: OpenRelated
}) {
  const id = useId()
  const shown = useMemo(
    () => rows && (owned ? rows : rows.filter((row) => !row.owned)),
    [rows, owned],
  )
  // Minimum width per column (in characters). Sized to the longest cell across all rows, so that
  // column widths do not shift with the drawn rows or the toggle.
  const widths = useMemo(
    () =>
      COLUMNS.map(({ name, value }) =>
        (rows ?? []).reduce(
          (widest, row) => Math.max(widest, value(row).length),
          name.length,
        ),
      ),
    [rows],
  )
  const gaps = [
    ...selfNotes,
    ...(owned ? notes : []),
    unmatchedNote(unmatched.self + (owned ? unmatched.owned : 0), owned),
  ].filter((note) => note !== null)
  const changes = shown?.some(
    ({ type }) => type === "Last exit" || type === "Condition",
  )

  return (
    // The table takes the remaining height. Without a set height, all rows are drawn and the header
    // does not stay at the top.
    <div className="flex h-full flex-col">
      <label htmlFor={id} className="flex items-center gap-2 px-2 pt-3 text-sm">
        <Checkbox
          id={id}
          checked={owned}
          onChange={() => onOwnedChange(!owned)}
        />
        Include events from objects it owns now
      </label>
      {error && (
        <p
          role="alert"
          className="px-2 pt-2 text-sm break-words text-destructive"
        >
          {errorText(error)}
        </p>
      )}
      {gaps.map((note) => (
        <p
          key={note}
          className="px-2 pt-2 text-sm break-words text-muted-foreground"
        >
          {note}
        </p>
      ))}
      {!error && !shown && (
        <p className="px-2 py-3 text-sm">
          <Loading label="Loading events…" />
        </p>
      )}
      {/* When something is missing, do not show "No events", so that it does not look like there
          are no problems */}
      {shown?.length === 0 && gaps.length === 0 && !error && (
        <p className="px-2 py-3 text-sm text-muted-foreground">
          {owned
            ? "No events for this resource or the objects it owns now"
            : "No events"}
        </p>
      )}
      {shown && shown.length > 0 && (
        <div className="flex min-h-40 flex-1 flex-col pt-2">
          <div className="min-h-0 flex-1">
            <Table
              rowHeight={28}
              scrollLabel="Events"
              aria-rowcount={shown.length + 1}
            >
              <TableHeader>
                <TableRow aria-rowindex={1}>
                  {COLUMNS.map(({ name }, at) => (
                    <TableHead
                      key={name}
                      // Add the left and right padding (px-2)
                      style={{ minWidth: `calc(${widths[at]}ch + 1rem)` }}
                    >
                      {name}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <VirtualTableBody
                count={shown.length}
                rowHeight={28}
                rowKey={(index) => shown[index].key}
              >
                {(index, rowProps) => (
                  <TableRow {...rowProps}>
                    {COLUMNS.map(({ name, value }) => {
                      const row = shown[index]
                      return (
                        <TableCell key={name}>
                          {name === "Object" && row.target ? (
                            <RelatedLink
                              target={row.target}
                              openRelated={openRelated}
                            >
                              {row.object}
                            </RelatedLink>
                          ) : (
                            value(row)
                          )}
                        </TableCell>
                      )
                    })}
                  </TableRow>
                )}
              </VirtualTableBody>
            </Table>
          </div>
        </div>
      )}
      {changes && (
        <p className="px-2 py-2 text-sm text-muted-foreground">
          {LAST_CHANGE_NOTE}
        </p>
      )}
    </div>
  )
}
