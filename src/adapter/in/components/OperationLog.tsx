import { memo, useCallback, useEffect, useLayoutEffect, useRef } from "react"
import { CopyButton } from "@/adapter/in/components/CopyButton"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"
import { Spinner } from "@/adapter/in/ui/spinner"
import {
  Table,
  TableCell,
  type TableControls,
  TableHead,
  TableHeader,
  TableRow,
  VirtualTableBody,
} from "@/adapter/in/ui/table"
import { formatBytes } from "@/domain/format"
import type { KubectlCommand } from "@/domain/kubectl"
import {
  actionText,
  batchResult,
  batchState,
  formatDuration,
  type LogRow,
  MAX_BATCHED,
  MAX_CHANGES,
  MAX_FAILED_READS,
  MAX_FORWARDED,
  MAX_OPERATIONS,
  type Operation,
  operationResult,
  operationState,
  readableTarget,
} from "@/domain/operation"
import { shortContextName } from "@/domain/tabs"

const pad = (value: number, width = 2) => String(value).padStart(width, "0")
const number = (value: number) => value.toLocaleString("en-US")

// Row height (px). The heading is the same height.
const ROW_HEIGHT = 24

// Formats a time like 13:45:02.120 (in the local time zone).
function timeOf(startedAt: number): string {
  const date = new Date(startedAt)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

// The table row hover overlay (background-image) is not stacked on the selected row. Stacked, the
// focus outline falls below 3:1 and the failure red below 4.5:1. data-selected has no value, so
// match it with data-[selected], which ignores the value (data-selected: matches only "true"). On
// the selected row fill, only the faint canceled text falls short of 4.5:1, so return the text to
// foreground (the failure red meets it).
const ROW_CLASS =
  "data-[selected]:bg-selected data-[selected]:bg-none data-[state=cancelled]:text-muted-foreground data-[state=failed]:text-destructive data-[selected]:data-[state=cancelled]:text-foreground"

// List of operations performed by the backend. Newest on top. Requests sent together are one row,
// and opening it lists the inner requests after it.
export function OperationLog({
  rows,
  filtered,
  error,
  selectedKey,
  onSelect,
  onToggle,
  reveal,
  onRevealed,
  commandOf,
  onCopy,
}: {
  // Newest first.
  rows: readonly LogRow[]
  // Whether filtering. Changes the text when there is not a single row.
  filtered: boolean
  // Why records could not be received.
  error: string
  // Selected row. Held by key, not index. Records are added on top and old ones are pushed out at
  // the limit, so indexes shift with every arrival. If the selected record is pushed out of the
  // list, go back to nothing selected.
  selectedKey: string | null
  onSelect: (key: string) => void
  // Opens or closes a batch.
  onToggle: (batchId: string) => void
  // Row requested from outside to be shown. A new value for each request.
  reveal: { key: string } | null
  // Moved to the requested row. If the request is not withdrawn, closing and reopening moves there
  // again.
  onRevealed: () => void
  // Matching kubectl command. null if it cannot be narrowed to one.
  commandOf: (operation: Operation) => KubectlCommand | null
  onCopy: (text: string) => Promise<void>
}) {
  const controls = useRef<TableControls>(null)
  // Row indexes shift with every arrival, so look it up in the order as of the press.
  const latest = useRef(rows)
  useLayoutEffect(() => {
    latest.current = rows
  })
  // Move the current row and focus to the requested row (receiving focus selects it).
  useEffect(() => {
    if (!reveal) return
    controls.current?.focusRow(() =>
      latest.current.findIndex((row) => row.key === reveal.key),
    )
    onRevealed()
  }, [reveal, onRevealed])
  const selected =
    selectedKey === null
      ? null
      : (rows.find((row) => row.key === selectedKey) ?? null)
  const nested = rows.some((row) => row.kind === "batch")
  // Returns from an inner row to the heading row.
  const focusBatch = useCallback(
    (batchId: string) =>
      controls.current?.focusRow(() =>
        latest.current.findIndex(
          (row) => row.kind === "batch" && row.batchId === batchId,
        ),
      ),
    [],
  )

  return (
    <>
      {error && (
        <p role="alert" className="px-3 py-2 text-sm text-destructive">
          Could not receive the Operation Log: {error}
        </p>
      )}
      {rows.length === 0 ? (
        <div className="space-y-1 p-3 text-muted-foreground">
          <p className="text-sm">
            {filtered ? "No operations match the filter" : "No operations yet"}
          </p>
          <p className="text-xs">
            <About />
          </p>
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1">
            {/* The table moves rows by key, so expose it as a grid. treegrid if there are rows
                that can open and close. */}
            <Table
              role={nested ? "treegrid" : "grid"}
              rowHeight={ROW_HEIGHT}
              className="text-xs"
              aria-rowcount={rows.length + 1}
            >
              <TableHeader className="sticky top-0 bg-background">
                <TableRow aria-rowindex={1}>
                  <TableHead>Time</TableHead>
                  <TableHead>Cluster</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead className="w-full">Target</TableHead>
                  <TableHead>Result</TableHead>
                  <TableHead className="text-right">Duration</TableHead>
                  <TableHead className="text-right">Size</TableHead>
                </TableRow>
              </TableHeader>
              {/* Renders only visible rows. New records arriving on top while older rows are
                  being read do not move the rows being read. */}
              <VirtualTableBody
                count={rows.length}
                rowHeight={ROW_HEIGHT}
                rowKey={(index) => rows[index].key}
                focusable
                keepScrollOnInsert
                controls={controls}
              >
                {(index, attributes) => {
                  const row = rows[index]
                  const shared = {
                    selected: row.key === selectedKey,
                    onSelect,
                    rowIndex: attributes["data-row-index"],
                    ariaRowIndex: attributes["aria-rowindex"],
                    tabIndex: attributes.tabIndex,
                  }
                  return row.kind === "batch" ? (
                    <BatchRow {...shared} batch={row} onToggle={onToggle} />
                  ) : (
                    <OperationRow
                      {...shared}
                      operation={row.operation}
                      level={nested ? (row.inside ? 2 : 1) : undefined}
                      onLeave={row.inside ? focusBatch : undefined}
                    />
                  )
                }}
              </VirtualTableBody>
            </Table>
          </div>
          <SelectedRow row={selected} commandOf={commandOf} onCopy={onCopy} />
        </>
      )}
    </>
  )
}

// Full text of the selected row. Rows are truncated to one line, so read the cut-off Target and
// Result here and select and copy them. The height is limited as a ratio of the frame, scrolling
// inside the box when it overflows (table rows remain even when the frame is low). The copy button
// is on the fixed first line so that it can be pressed without scrolling.
function SelectedRow({
  row,
  commandOf,
  onCopy,
}: {
  row: LogRow | null
  commandOf: (operation: Operation) => KubectlCommand | null
  onCopy: (text: string) => Promise<void>
}) {
  const operation = row?.kind === "operation" ? row.operation : null
  const kubectl = operation && commandOf(operation)
  return (
    <section
      aria-label="Selected operation"
      className="flex max-h-2/5 shrink-0 flex-col border-t text-xs select-text"
    >
      {operation && (
        <div className="flex items-center gap-2 px-3 pt-1">
          <p className="min-w-0 truncate font-mono">
            {[
              timeOf(operation.startedAt),
              operation.context,
              operation.action,
              operation.purpose && `(${actionText(operation)})`,
            ]
              .filter(Boolean)
              .join(" ")}
          </p>
          {/* When the selected row changes, clear the notice of having copied the previous row. */}
          <div
            key={operation.id}
            className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground"
          >
            {kubectl && (
              <span>
                kubectl
                <CopyButton
                  label="Copy kubectl command"
                  text={kubectl.command}
                  onCopy={onCopy}
                />
              </span>
            )}
            {operation.auditId && (
              <span>
                Audit ID
                <CopyButton
                  label="Copy audit ID"
                  text={operation.auditId}
                  onCopy={onCopy}
                />
              </span>
            )}
          </div>
        </div>
      )}
      {/* Make the box focusable so that the overflow can be read with arrow keys (WebKit does
          not Tab-stop on scroll frames). */}
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: to scroll the overflowing full text with the keyboard
        tabIndex={0}
        className="min-h-0 overflow-auto px-3 py-1 outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {row === null ? (
          <p className="text-muted-foreground">
            Select an operation to see its full target and result. <About />
          </p>
        ) : row.kind === "batch" ? (
          <>
            <p>{row.label}</p>
            <p>{batchResult(row)}</p>
            <p className="text-muted-foreground">
              {row.open
                ? "Select a request below it to see its full target and result."
                : "Press Enter to show its requests."}
            </p>
          </>
        ) : (
          <OperationDetails operation={row.operation} kubectl={kubectl} />
        )}
      </div>
    </section>
  )
}

// What is kept, and up to how many.
const About = () => (
  <>
    The log shows requests to the Kubernetes API, files read and written,
    commands run by the app, requests sent to test a route, and requests that
    check for updates. The latest {number(MAX_OPERATIONS)} are kept until the
    app closes, plus the latest {number(MAX_CHANGES)} requests that change the
    cluster or run exec or attach (Shell, Attach, Debug, Upload, Download), the
    latest {number(MAX_FAILED_READS)} reads that the API server answered with an
    error, the latest {number(MAX_BATCHED)} requests that are grouped into one
    row, and the latest {number(MAX_FORWARDED)} requests sent for port forwards.
  </>
)

function OperationDetails({
  operation,
  kubectl,
}: {
  operation: Operation
  kubectl: KubectlCommand | null
}) {
  const isApi = operation.kind === "api"
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3">
      <dt className="text-muted-foreground">Target</dt>
      <dd className="font-mono whitespace-pre-wrap wrap-anywhere">
        {readableTarget(operation.target)}
      </dd>
      <dt className="text-muted-foreground">Result</dt>
      <dd className="whitespace-pre-wrap wrap-anywhere">
        {operationResult(operation)}
      </dd>
      {operation.warnings.length > 0 && (
        <>
          <dt className="text-muted-foreground">Warnings</dt>
          {/* Warnings with the same text can appear, so join them into one string. */}
          <dd className="whitespace-pre-wrap wrap-anywhere">
            {operation.warnings.join("\n")}
          </dd>
        </>
      )}
      {isApi && (
        <>
          <dt className="text-muted-foreground">kubectl</dt>
          <dd className="wrap-anywhere">
            {kubectl ? (
              <>
                <span className="font-mono">{kubectl.command}</span>
                {kubectl.note && (
                  <span className="block text-muted-foreground">
                    {kubectl.note}
                  </span>
                )}
              </>
            ) : (
              "No single kubectl equivalent"
            )}
          </dd>
        </>
      )}
      {/* For requests with no response, the absence of a number means nothing, so omit the whole
          item. */}
      {isApi && operation.status !== null && (
        <>
          <dt className="text-muted-foreground">Audit ID</dt>
          <dd className="wrap-anywhere">
            {operation.auditId ? (
              <span className="font-mono">{operation.auditId}</span>
            ) : (
              "Not returned by the server"
            )}
          </dd>
        </>
      )}
    </dl>
  )
}

interface RowProps {
  selected: boolean
  onSelect: (key: string) => void
  rowIndex: number
  ariaRowIndex: number
  tabIndex?: 0 | -1
}

// Heading row of a batch. Opens and closes with a row press, Enter, or Space; → opens and ← closes.
function BatchRow({
  batch,
  onToggle,
  selected,
  onSelect,
  rowIndex,
  ariaRowIndex,
  tabIndex,
}: RowProps & {
  batch: Extract<LogRow, { kind: "batch" }>
  onToggle: (batchId: string) => void
}) {
  const state = batchState(batch)
  const result = batchResult(batch)
  const [newest] = batch.shown
  const toggle = () => onToggle(batch.batchId)
  return (
    <TableRow
      data-row-index={rowIndex}
      aria-rowindex={ariaRowIndex}
      aria-level={1}
      aria-expanded={batch.open}
      tabIndex={tabIndex}
      data-state={state}
      data-selected={selected ? "" : undefined}
      aria-selected={selected}
      onFocus={() => onSelect(batch.key)}
      onClick={toggle}
      onKeyDown={(event) => {
        const wanted =
          event.key === "Enter" || event.key === " "
            ? !batch.open
            : event.key === "ArrowRight"
              ? true
              : event.key === "ArrowLeft"
                ? false
                : null
        if (wanted === null) return
        event.preventDefault()
        if (wanted !== batch.open) toggle()
      }}
      className={`cursor-pointer ${ROW_CLASS}`}
    >
      <TableCell className="font-mono tabular-nums">
        {timeOf(newest.startedAt)}
      </TableCell>
      <ClusterCell context={newest.context} />
      <TableCell className="max-w-0 truncate" colSpan={2} title={batch.label}>
        <span className="flex items-center gap-1">
          <ChevronDownIcon
            className={`size-3 shrink-0 ${batch.open ? "" : "-rotate-90"}`}
          />
          <span className="truncate">{batch.label}</span>
        </span>
      </TableCell>
      <ResultCell state={state} result={result} />
      <TableCell />
      <TableCell />
    </TableRow>
  )
}

// So that long cloud context names do not squash the Target column, use the same short name as the
// tab heading. The full name appears in title and in the box below when the row is selected.
const ClusterCell = ({ context }: { context: string | null }) => (
  <TableCell className="max-w-48 truncate" title={context ?? undefined}>
    {shortContextName(context ?? "")}
  </TableCell>
)

// To keep row heights even, failed rows are truncated to one line too. The full text appears in the
// box below the table when the row is selected.
const ResultCell = ({ state, result }: { state: string; result: string }) => (
  <TableCell className="max-w-64 truncate" title={result}>
    <span className="flex items-center gap-1.5">
      {state === "running" && <Spinner className="size-3" />}
      {result}
    </span>
  </TableCell>
)

// The whole list is re-rendered every time a record arrives, so unchanged rows are not re-rendered
// (mergeOperations keeps records that did not change as the same object). The row attributes passed
// by the table are a new object on every render, so receive them split into values.
const OperationRow = memo(function OperationRow({
  operation,
  level,
  onLeave,
  selected,
  onSelect,
  rowIndex,
  ariaRowIndex,
  tabIndex,
}: RowProps & {
  operation: Operation
  // Depth when there are batches. 2 for inner requests.
  level?: number
  // Returns from a row inside a batch to the heading row.
  onLeave?: (batchId: string) => void
}) {
  const state = operationState(operation)
  const target = readableTarget(operation.target)
  return (
    <TableRow
      data-row-index={rowIndex}
      aria-rowindex={ariaRowIndex}
      aria-level={level}
      tabIndex={tabIndex}
      data-state={state}
      data-selected={selected ? "" : undefined}
      // The selected state is conveyed not by the table's current row but by the record whose full
      // text is in the box below. Nothing is selected at first. When the selected record is pushed
      // out by the limit, the current row remains but the selection is cleared.
      aria-selected={selected}
      // The row gets focus when pressed and when moved to with ↑ ↓.
      onFocus={() => onSelect(String(operation.id))}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" || !onLeave || !operation.batch) return
        event.preventDefault()
        onLeave(operation.batch.id)
      }}
      className={ROW_CLASS}
    >
      <TableCell className="font-mono tabular-nums">
        {timeOf(operation.startedAt)}
      </TableCell>
      <ClusterCell context={operation.context} />
      <TableCell className={`font-mono ${onLeave ? "pl-6" : ""}`}>
        {actionText(operation)}
      </TableCell>
      <TableCell className="max-w-0 truncate font-mono" title={target}>
        {target}
      </TableCell>
      <ResultCell state={state} result={operationResult(operation)} />
      <TableCell className="text-right tabular-nums">
        {formatDuration(operation.durationMs)}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {formatBytes(operation.bytes)}
      </TableCell>
    </TableRow>
  )
})
