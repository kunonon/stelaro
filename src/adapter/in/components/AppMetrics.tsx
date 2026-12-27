import { type RefObject, useId, useMemo, useRef, useState } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { daySeconds } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { useFocusPanelOnRemoval } from "@/adapter/in/components/overview/focus-panel"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { TwoLines } from "@/adapter/in/components/PodGrid"
import { SuggestedInput } from "@/adapter/in/components/SuggestedInput"
import type { AppMetricsValue } from "@/adapter/in/hooks/useAppMetrics"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  VirtualTableBody,
} from "@/adapter/in/ui/table"
import { filterMetrics, type MetricRow } from "@/domain/app-metrics"
import { plural } from "@/domain/plural"

const ROW_HEIGHT = 44

const count = (value: number) => value.toLocaleString("en-US")

// It is removed when reading finishes, so move the focus that was inside it to the Read button.
function CancelButton({
  onClick,
  next,
}: {
  onClick: () => void
  next: RefObject<HTMLButtonElement | null>
}) {
  const button = useRef<HTMLButtonElement>(null)
  useFocusPanelOnRemoval(button, () => next.current)
  return (
    <Button ref={button} variant="outline" onClick={onClick}>
      Cancel
    </Button>
  )
}

// Table of the metrics (Prometheus format) that Pods expose. Read only when Read is pressed.
export function AppMetrics({
  isPod,
  port,
  path,
  ports,
  onChange,
  blocked,
  busy,
  progress,
  read,
  cancel,
  pods,
  running,
  rows,
  openOverview,
}: Omit<AppMetricsValue, "refresh">) {
  const id = useId()
  const readButton = useRef<HTMLButtonElement>(null)
  const [filter, setFilter] = useState("")
  const shown = useMemo(() => filterMetrics(rows, filter), [rows, filter])
  const answered = pods?.filter(({ now }) => now) ?? []
  const failed = pods?.filter(({ error }) => error) ?? []
  const cut = answered.filter(({ now }) => now?.truncated)
  const compared = answered.some(({ before }) => before)
  const readAt = Math.max(0, ...answered.map(({ now }) => now?.readAt ?? 0))
  const columns: { name: string; cell: (row: MetricRow) => string }[] = isPod
    ? [
        { name: "Value", cell: ({ cells }) => cells[0]?.value ?? "" },
        { name: "Per second", cell: ({ cells }) => cells[0]?.rate || "—" },
      ]
    : (pods ?? []).flatMap(({ name, now }, at) =>
        now
          ? {
              name,
              cell: ({ cells }) => cells[at]?.rate || cells[at]?.value || "—",
            }
          : [],
      )
  return (
    <>
      <div className="flex flex-col gap-2 border-b p-3 text-sm">
        {isPod && (
          <p>
            <JumpButton onClick={openOverview}>
              CPU and memory history is in Overview
            </JumpButton>
          </p>
        )}
        <form
          className="flex flex-wrap items-start gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            read()
          }}
        >
          <SuggestedInput
            id={`${id}-port`}
            label="Port"
            value={port}
            suggestions={ports}
            onChange={(value) => onChange({ port: value })}
          />
          <SuggestedInput
            id={`${id}-path`}
            label="Path"
            value={path}
            suggestions={[]}
            onChange={(value) => onChange({ path: value })}
          />
          <div className="flex gap-2 pt-5">
            <DisabledHint reason={busy ? "" : blocked}>
              <Button
                ref={readButton}
                type="submit"
                variant="outline"
                disabled={busy || blocked !== null}
                focusableWhenDisabled
              >
                {pods ? "Read again" : "Read"}
              </Button>
            </DisabledHint>
            {busy && <CancelButton onClick={cancel} next={readButton} />}
          </div>
        </form>
        {busy && (
          <Loading
            label="Reading metrics…"
            progress={progress.total > 1 ? progress : null}
          />
        )}
        <div role="status" className="wrap-anywhere empty:hidden">
          {!busy && pods && (
            <>
              {answered.length > 0 && (
                <p>
                  {`Read ${plural(rows.length, "metric")} at ${daySeconds(readAt, Date.now())}.`}
                  {!compared &&
                    rows.some(({ cumulative }) => cumulative) &&
                    " Read again to see how fast counters grow."}
                </p>
              )}
              {running > pods.length && (
                <p>
                  {`Only ${pods.length} of ${count(running)} running pods were read.`}
                </p>
              )}
              {cut.length > 0 && (
                <p>
                  {`The answer${isPod ? "" : ` of ${cut.map(({ name }) => name).join(", ")}`} was too large, so only the first part is shown.`}
                </p>
              )}
              {failed.map(({ uid, name, error }) => (
                <p key={uid} className="text-destructive">
                  {`Could not read ${isPod ? "metrics" : name}: ${error}`}
                </p>
              ))}
            </>
          )}
        </div>
        {rows.length > 0 && (
          <div className="flex items-center gap-2">
            <Input
              aria-label="Filter metrics"
              placeholder="Filter by name or label"
              className="h-7 max-w-sm"
              value={filter}
              spellCheck={false}
              onChange={(event) => setFilter(event.currentTarget.value)}
            />
            {filter.trim() !== "" && (
              <span role="status" className="text-muted-foreground">
                {`${count(shown.length)} of ${count(rows.length)}`}
              </span>
            )}
          </div>
        )}
      </div>
      {rows.length > 0 && (
        <div className="min-h-40 flex-1">
          <Table
            rowHeight={ROW_HEIGHT}
            scrollLabel="App metrics"
            aria-rowcount={shown.length + 1}
          >
            <TableHeader>
              <TableRow aria-rowindex={1}>
                <TableHead>Metric</TableHead>
                <TableHead>Type</TableHead>
                {columns.map(({ name }) => (
                  <TableHead key={name} className="min-w-28">
                    {name}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <VirtualTableBody
              count={shown.length}
              rowHeight={ROW_HEIGHT}
              rowKey={(index) => shown[index].key}
            >
              {(index, rowProps) => {
                const row = shown[index]
                return (
                  <TableRow {...rowProps}>
                    <TableCell title={`${row.name}${row.labels}`}>
                      <div
                        className={`${isPod ? "w-lg" : "w-sm"} [&>*]:truncate`}
                      >
                        <TwoLines first={row.name} second={row.labels || " "} />
                      </div>
                    </TableCell>
                    <TableCell>{row.kind || "—"}</TableCell>
                    {columns.map(({ name, cell }) => (
                      <TableCell key={name} className="tabular-nums">
                        {cell(row)}
                      </TableCell>
                    ))}
                  </TableRow>
                )
              }}
            </VirtualTableBody>
          </Table>
        </div>
      )}
    </>
  )
}
