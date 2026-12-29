import { FieldList } from "@/adapter/in/components/FieldList"
import { Loading } from "@/adapter/in/components/Loading"
import { Button } from "@/adapter/in/ui/button"
import { RefreshIcon } from "@/adapter/in/ui/icons"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  VirtualTableBody,
} from "@/adapter/in/ui/table"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import { columnWidths } from "@/domain/columns"
import { errorText } from "@/domain/error-text"
import type { OverviewField } from "@/domain/overview"
import { cappedNote } from "@/domain/read-note"
import type { ResourceTable } from "@/domain/resource"

const ROW_HEIGHT = 28

// The last read values of a resource that disappeared from the list, and the events that remain
export function GoneTool({
  kind,
  fields,
  events,
  error,
  loading,
  onRefresh,
}: {
  kind: string
  fields: OverviewField[]
  // Events narrowed by uid, with the same columns and order as the detail Events tab. null if not
  // read yet.
  events: ResourceTable | null
  error: string
  loading: boolean
  onRefresh: () => void
}) {
  const widths = events ? columnWidths(events, events.columns) : []
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4 text-sm">
      <p>
        {`This ${kind} is no longer in the list. These are the last values that were read.`}
      </p>
      <FieldList fields={fields} />
      <section aria-label="Events" className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h3 className="font-semibold">Events</h3>
          <Tooltip content="Refresh events">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Refresh events"
              disabled={loading}
              focusableWhenDisabled
              onClick={onRefresh}
            >
              <RefreshIcon
                className={
                  loading
                    ? "motion-safe:animate-spin motion-reduce:animate-pulse"
                    : undefined
                }
              />
            </Button>
          </Tooltip>
        </div>
        {error && (
          <p role="alert" className="break-words text-destructive">
            {errorText(error)}
          </p>
        )}
        {!events && !error && <Loading label="Loading events…" />}
        {events?.rows.length === 0 && (
          <p className="text-muted-foreground">
            {`No events are left for this ${kind}. The cluster keeps events for a limited time only.`}
          </p>
        )}
        {events?.truncated && (
          <p className="text-muted-foreground">
            {cappedNote("events", events.rows.length)}
          </p>
        )}
        {events && events.rows.length > 0 && (
          <Table
            rowHeight={ROW_HEIGHT}
            scrollLabel="Events"
            aria-rowcount={events.rows.length + 1}
          >
            <TableHeader>
              <TableRow aria-rowindex={1}>
                {events.columns.map((column, at) => (
                  <TableHead
                    key={column}
                    // Add the left and right padding (px-2)
                    style={{ minWidth: `calc(${widths[at]}ch + 1rem)` }}
                  >
                    {column}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <VirtualTableBody
              count={events.rows.length}
              rowHeight={ROW_HEIGHT}
              rowKey={(index) => events.rows[index].key}
            >
              {(index, rowProps) => (
                <TableRow {...rowProps}>
                  {events.columns.map((column, at) => (
                    <TableCell key={column}>
                      {events.rows[index].cells[at]}
                    </TableCell>
                  ))}
                </TableRow>
              )}
            </VirtualTableBody>
          </Table>
        )}
      </section>
    </div>
  )
}
