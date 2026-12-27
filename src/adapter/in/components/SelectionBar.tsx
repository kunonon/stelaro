import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import type { RowPicking } from "@/adapter/in/hooks/useRowSelection"
import { Button } from "@/adapter/in/ui/button"
import { CheckIcon, LockIcon } from "@/adapter/in/ui/icons"
import { focusCurrentRow } from "@/adapter/in/ui/table-focus"
import type { BulkItem } from "@/domain/bulk-change"

// Mark at the head of a selected row. aria-selected on a plain table row is not announced, so also
// convey it in text.
export function PickedMark() {
  return (
    <span className="relative">
      <CheckIcon className="mr-1 inline-block size-3.5" />
      <span className="sr-only">Selected </span>
    </span>
  )
}

// Shown in the list heading (ListHeader's selection) only while rows are selected. Lists the
// selected count and bulk actions. Does not wrap, so as not to change the heading height. shown is
// the displayed rows; the part hidden by search filtering is conveyed as a count.
export function SelectionBar({
  picking: { items, readOnly, actions, clear },
  shown,
}: {
  picking: RowPicking
  shown: () => readonly (BulkItem | null)[]
}) {
  const visible = new Set(shown().map((item) => item?.uid))
  const hidden = items.filter(({ uid }) => !visible.has(uid)).length
  const text = `${items.length.toLocaleString("en-US")} selected${hidden > 0 ? `, ${hidden.toLocaleString("en-US")} not shown` : ""}`
  return (
    // If width is insufficient, shrink the title then the count, and do not cut the buttons.
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <span role="status" title={text} className="min-w-0 truncate">
        {text}
      </span>
      {actions.map(({ id, label, blocked, onSelect }) => (
        <ReadOnlyHint key={id} readOnly={readOnly} blocked={blocked}>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={readOnly || blocked !== null}
            focusableWhenDisabled
            onClick={onSelect}
          >
            {readOnly && <LockIcon />}
            {label}
          </Button>
        </ReadOnlyHint>
      ))}
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0"
        aria-label="Clear selection"
        onClick={(event) => {
          // Pressing removes the whole line, so move focus to the table's current row first.
          const list = event.currentTarget.closest("section")
          if (list) focusCurrentRow(list)
          clear()
        }}
      >
        Clear
      </Button>
    </div>
  )
}
