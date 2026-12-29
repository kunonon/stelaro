import { useEffect, useRef, useState } from "react"
import { TabClusterMark } from "@/adapter/in/components/ClusterMark"
import { CopyButton } from "@/adapter/in/components/CopyButton"
import {
  detailPanel,
  useFocusPanelOnRemoval,
} from "@/adapter/in/components/overview/focus-panel"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import type {
  DataRow,
  DataSectionValue,
} from "@/adapter/in/hooks/useDataEntries"
import { Button } from "@/adapter/in/ui/button"
import { LockIcon } from "@/adapter/in/ui/icons"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/adapter/in/ui/table"
import { Textarea } from "@/adapter/in/ui/textarea"
import { endsWithNewline, forInput } from "@/domain/data-entries"
import { formatBytes } from "@/domain/format"
import { plural } from "@/domain/plural"

const ROW_HEIGHT = 32
const ROW_LIMIT = 40
// Value length that fits in a table cell. Longer or multi-line values open below the row.
const INLINE_LIMIT = 80

// The row when stacked in 2 levels, and the field that opens below the row
const STACKED = "@max-[36rem]:grid @max-[36rem]:grid-cols-[minmax(0,1fr)_auto]"
const STACKED_WIDE = "@max-[36rem]:col-span-2 @max-[36rem]:h-auto"

const isInline = (text: string) =>
  text.length <= INLINE_LIMIT && !/[\r\n]/.test(text.replace(/\r?\n$/, ""))

// The state of the value, visible without opening
function Value({ row: { text, size, hidden } }: { row: DataRow }) {
  const note = (words: string) => (
    <span className="text-muted-foreground">{words}</span>
  )
  if (size === null) return note("Not valid base64")
  if (text === null) return note("Not text")
  if (text === "") return note("Empty")
  if (hidden) return note("Hidden")
  if (isInline(text))
    return (
      <span className="font-mono text-xs whitespace-pre-wrap">
        {text.replace(/\r?\n$/, "")}
      </span>
    )
  return note(
    plural(text.replace(/\r?\n$/, "").split(/\r\n|\r|\n/).length, "line"),
  )
}

// The table of ConfigMap and Secret values. The values belong to the same draft as the YAML tab,
// and saving goes through the YAML tab's review screen.
export function DataSection({
  kind,
  invalid,
  rows,
  changes,
  errors,
  busy,
  immutable,
  readOnly,
  onShow,
  onEdit,
  onUndo,
  onReview,
  onCopy,
}: Omit<DataSectionValue, "refresh" | "uid"> & {
  onCopy?: (text: string) => Promise<void>
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [failure, setFailure] = useState<{ key: string; text: string } | null>(
    null,
  )
  const [all, setAll] = useState(false)
  const settle = (key: string, text: string) =>
    setFailure(text === "" ? null : { key, text })
  const touched = changes
    ? [
        { label: "Changed", keys: changes.changed },
        { label: "Added", keys: changes.added },
        { label: "Removed", keys: changes.removed },
      ].filter(({ keys }) => keys.length > 0)
    : []
  const lock = immutable
    ? `This ${kind} is immutable. Its values cannot be changed.`
    : null
  return (
    <OverviewSection
      id="data"
      title="Data"
      summary={[
        plural(rows.length, "key"),
        ...(touched.length > 0 ? ["edited"] : []),
      ].join(", ")}
      initiallyOpen
    >
      {invalid ? (
        <p className="text-muted-foreground">
          Fix the errors in the YAML tab to see the values here.
        </p>
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground">This {kind} has no values.</p>
      ) : (
        // In a narrow pane each item is stacked in 2 levels: the key name and buttons on top, the
        // value and size below. Scrolling sideways would make it unclear which key a button belongs
        // to. Column widths are not set by content, so that editing and copying do not move the
        // columns.
        <div className="@container">
          <Table
            rowHeight={ROW_HEIGHT}
            scrollLabel="Data"
            className="@max-[36rem]:block @max-[36rem]:[&>tbody]:block @max-[36rem]:[&>thead]:hidden"
          >
            <TableHeader>
              <TableRow>
                <TableHead className="w-2/5">Key</TableHead>
                <TableHead>Value</TableHead>
                <TableHead className="w-px">Size</TableHead>
                <TableHead className="w-px">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(all ? rows : rows.slice(0, ROW_LIMIT)).map((row) => (
                <Entry
                  key={row.key}
                  row={row}
                  editing={editing === row.key}
                  locked={readOnly || immutable || busy}
                  readOnly={readOnly}
                  reason={lock ?? row.fixed}
                  error={failure?.key === row.key ? failure.text : ""}
                  onEditing={(open) => {
                    setEditing(open ? row.key : null)
                    setFailure(null)
                  }}
                  onShow={(show) => onShow(row.key, show)}
                  onEdit={(typed) => settle(row.key, onEdit(row, typed))}
                  onUndo={() => settle(row.key, onUndo(row.key))}
                  onCopy={onCopy}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {!invalid && rows.length > ROW_LIMIT && (
        <div className="mt-1.5">
          <JumpButton onClick={() => setAll(!all)}>
            {all
              ? `Show first ${ROW_LIMIT}`
              : `Show all ${rows.length.toLocaleString("en-US")}`}
          </JumpButton>
        </div>
      )}
      {/* Lets the user read the changed keys before proceeding to save */}
      <div className="mt-2 flex flex-wrap items-center gap-2 empty:mt-0">
        <p role="status" className="min-w-0 wrap-anywhere empty:hidden">
          {touched.length > 0 &&
            `${touched
              .map(({ label, keys }) => `${label}: ${keys.join(", ")}`)
              .join(". ")}. Not saved yet.`}
        </p>
        {touched.length > 0 && <TabClusterMark />}
        {touched.length > 0 && (
          <ReadOnlyHint readOnly={readOnly}>
            <Button
              size="sm"
              disabled={readOnly || busy || errors.length > 0}
              focusableWhenDisabled={readOnly || busy}
              onClick={onReview}
            >
              {readOnly && <LockIcon />}
              Review and save
            </Button>
          </ReadOnlyHint>
        )}
      </div>
      {touched.length > 0 &&
        errors.map((message) => (
          <p key={message} className="mt-1.5 break-words text-destructive">
            {message}
          </p>
        ))}
    </OverviewSection>
  )
}

function Entry({
  row,
  editing,
  locked,
  readOnly,
  reason,
  error,
  onEditing,
  onShow,
  onEdit,
  onUndo,
  onCopy,
}: {
  row: DataRow
  editing: boolean
  // Whether the value cannot be changed now (including while waiting)
  locked: boolean
  readOnly: boolean
  // Why it cannot be edited, other than readonly
  reason: string | null
  error: string
  onEditing: (open: boolean) => void
  onShow: (show: boolean) => void
  onEdit: (typed: string) => void
  onUndo: () => void
  onCopy?: (text: string) => Promise<void>
}) {
  const { key, text, size, hidden, shown, change } = row
  const input = useRef<HTMLTextAreaElement>(null)
  // Makes the opened input ready for typing
  useEffect(() => {
    if (editing) input.current?.focus()
  }, [editing])
  const long = text !== null && !isInline(text)
  const open = text !== null && (editing || (shown && long))
  const fixed = readOnly || reason !== null
  const notes = [
    ...(text !== null && endsWithNewline(text) ? ["Ends with a newline"] : []),
    ...(change === "changed" ? ["Changed"] : change ? ["Added"] : []),
  ]
  return (
    <>
      <TableRow className={`${STACKED} ${open || error ? "border-b-0" : ""}`}>
        <TableCell className="py-1 whitespace-normal wrap-anywhere @max-[36rem]:h-auto">
          <div className="min-w-32">
            <span className="font-mono text-xs">{key}</span>
            {notes.length > 0 && (
              <span className="block text-xs text-muted-foreground">
                {notes.join(", ")}
              </span>
            )}
            {/* It appears and disappears, so it goes where it does not change column widths */}
            {change !== null && (
              <UndoButton
                name={key}
                removesRow={change === "added"}
                disabled={locked}
                onClick={onUndo}
              />
            )}
          </div>
        </TableCell>
        <TableCell
          className={`py-1 whitespace-normal wrap-anywhere @max-[36rem]:row-start-2 @max-[36rem]:h-auto`}
        >
          <div className="min-w-32">{editing ? null : <Value row={row} />}</div>
        </TableCell>
        <TableCell className="py-1 @max-[36rem]:row-start-2 @max-[36rem]:h-auto @max-[36rem]:text-right">
          <div className="min-w-14">{formatBytes(size) || "—"}</div>
        </TableCell>
        <TableCell className="py-1 @max-[36rem]:h-auto">
          <div className="flex items-center justify-end gap-1">
            {/* An empty value has nothing to show */}
            {text !== null && text !== "" && (hidden || shown || long) && (
              <Button
                variant="outline"
                size="xs"
                className="min-w-12"
                aria-label={`${shown ? "Hide" : "Show"} ${key}`}
                disabled={editing}
                focusableWhenDisabled
                onClick={() => onShow(!shown)}
              >
                {shown ? "Hide" : "Show"}
              </Button>
            )}
            <ReadOnlyHint readOnly={readOnly} reason={reason}>
              <Button
                variant="outline"
                size="xs"
                className="min-w-12"
                data-edit
                aria-label={`${editing ? "Done editing" : "Edit"} ${key}`}
                disabled={fixed && !editing}
                focusableWhenDisabled
                onClick={() => onEditing(!editing)}
              >
                {editing ? "Done" : "Edit"}
              </Button>
            </ReadOnlyHint>
            {/* Keeps the button column aligned for values that cannot be copied and for "Copied"
                after a press */}
            <span className="inline-flex min-w-14 justify-end">
              {text !== null && onCopy && (
                <CopyButton label={`Copy ${key}`} text={text} onCopy={onCopy} />
              )}
            </span>
          </div>
        </TableCell>
      </TableRow>
      {open && (
        <TableRow className={`hover:[background-image:none] ${STACKED}`}>
          <TableCell
            colSpan={4}
            className={`pt-1 pb-2 whitespace-normal ${STACKED_WIDE}`}
          >
            <Textarea
              ref={input}
              aria-label={`Value of ${key}`}
              spellCheck={false}
              autoComplete="off"
              className={`max-h-80 min-h-8 font-mono text-xs ${editing ? "" : "bg-muted/50"}`}
              readOnly={!editing || locked}
              value={forInput(text)}
              onChange={(event) => onEdit(event.target.value)}
            />
          </TableCell>
        </TableRow>
      )}
      {error && (
        <TableRow className={`hover:[background-image:none] ${STACKED}`}>
          <TableCell
            colSpan={4}
            className={`pt-0 pb-2 whitespace-normal ${STACKED_WIDE}`}
          >
            <p role="alert" className="text-destructive">
              {error}
            </p>
          </TableCell>
        </TableRow>
      )}
    </>
  )
}

// Undoing an added key removes its row, so select the Edit of the adjacent key (or the overview
// panel if none)
const editButton = (element: HTMLElement) => {
  const own = element.closest("tr")?.querySelector<HTMLElement>("[data-edit]")
  if (!own || element.dataset.removesRow === undefined) return own
  const all = [
    ...(element
      .closest("table")
      ?.querySelectorAll<HTMLElement>("[data-edit]") ?? []),
  ]
  const at = all.indexOf(own)
  return all[at + 1] ?? all[at - 1] ?? detailPanel(element)
}

// The button that disappears once undone. If it disappears while holding focus, move to the Edit of
// the remaining row.
function UndoButton({
  name,
  removesRow,
  disabled,
  onClick,
}: {
  name: string
  // Whether undoing removes the whole row
  removesRow: boolean
  disabled: boolean
  onClick: () => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  useFocusPanelOnRemoval(button, editButton)
  return (
    <Button
      ref={button}
      variant="outline"
      size="xs"
      aria-label={`Undo ${name}`}
      data-removes-row={removesRow ? "" : undefined}
      disabled={disabled}
      focusableWhenDisabled
      onClick={onClick}
    >
      Undo
    </Button>
  )
}
