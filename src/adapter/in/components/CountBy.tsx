import { type RefObject, useId } from "react"
import { Button } from "@/adapter/in/ui/button"
import { CloseIcon } from "@/adapter/in/ui/icons"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import { countBy, isSearchable } from "@/domain/count-by"
import { fieldKey } from "@/domain/field-key"
import { isKeyColumn } from "@/domain/key-columns"
import type { ResourceTable } from "@/domain/resource"

// Number of values listed.
const SHOWN_VALUES = 20

// Bar that counts the rows on display by the values of the chosen column and lists them in
// descending order. Pressing a value adds it to the search conditions.
export function CountBy({
  selectRef,
  table,
  columns,
  column,
  scope,
  onColumnChange,
  onPick,
  onClose,
}: {
  // Column selector. Whoever opened the bar moves focus to it on opening.
  selectRef: RefObject<HTMLSelectElement | null>
  // Table after filtering by the search.
  table: ResourceTable
  // Selectable columns.
  columns: readonly string[]
  column: string
  // Sentence about the counted range ("Counted in the first 5,000 items"). Empty if everything was
  // counted.
  scope: string
  onColumnChange: (column: string) => void
  // Search field name and value.
  onPick: (field: string, value: string) => void
  onClose: () => void
}) {
  const id = useId()
  const counts = countBy(table, column)
  const more = counts.length - SHOWN_VALUES
  return (
    <section
      aria-label="Count by"
      className="flex shrink-0 items-start gap-2 border-b px-3 py-1.5 text-sm"
    >
      <label
        htmlFor={id}
        className="shrink-0 py-1 whitespace-nowrap text-muted-foreground"
      >
        Count by
      </label>
      <NativeSelect
        ref={selectRef}
        id={id}
        size="sm"
        className="shrink-0"
        value={column}
        onChange={(event) => onColumnChange(event.currentTarget.value)}
      >
        {/* A column that became unselectable because of the filtered result is kept while
            selected. */}
        {(columns.includes(column) ? columns : [column, ...columns]).map(
          (name) => (
            <NativeSelectOption key={name} value={name}>
              {name}
            </NativeSelectOption>
          ),
        )}
      </NativeSelect>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <ul className="-my-0.5 flex max-h-20 flex-wrap items-center gap-1 overflow-y-auto py-0.5">
          {counts.slice(0, SHOWN_VALUES).map(({ value, count }) => {
            const number = count.toLocaleString("en-US")
            return (
              <li key={value}>
                {isSearchable(value) ? (
                  <Tooltip content={value} className="wrap-anywhere">
                    <Button
                      variant="outline"
                      size="sm"
                      className="max-w-64"
                      aria-label={`Show ${column} ${value}, ${number}`}
                      onClick={() =>
                        // For label and annotation columns, the capitals and symbols of the key are
                        // also part of the condition.
                        onPick(
                          isKeyColumn(column) ? column : fieldKey(column),
                          value,
                        )
                      }
                    >
                      <span className="truncate">{value}</span>
                      <span className="text-muted-foreground tabular-nums">
                        {number}
                      </span>
                    </Button>
                  </Tooltip>
                ) : (
                  // Value that cannot be written as a search condition.
                  <span className="px-2.5 text-muted-foreground">
                    {`${value || "(empty)"} ${number}`}
                  </span>
                )}
              </li>
            )
          })}
        </ul>
        {/* Placed outside the list of values so that it is not hidden by scrolling even with
            many values. */}
        {(more > 0 || scope) && (
          <p className="flex flex-wrap gap-x-3 px-1">
            {scope && <span className="text-warning">{scope}</span>}
            {more > 0 && (
              <span className="text-muted-foreground">
                {`${more.toLocaleString("en-US")} more ${more === 1 ? "value" : "values"}`}
              </span>
            )}
          </p>
        )}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Close Count by"
        onClick={onClose}
      >
        <CloseIcon />
      </Button>
    </section>
  )
}
