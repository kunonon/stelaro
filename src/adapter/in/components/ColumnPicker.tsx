import { useId, useState } from "react"
import {
  KeyColumnPicker,
  type KeyColumnsProps,
} from "@/adapter/in/components/KeyColumnPicker"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { ArrowDownIcon, ArrowUpIcon } from "@/adapter/in/ui/icons"
import { moveColumn, toggleColumn } from "@/domain/columns"
import { isKeyColumn } from "@/domain/key-columns"

export interface ColumnPickerProps {
  // Columns shown, in display order.
  shown: string[]
  // All selectable columns, in default order.
  available: string[]
  // The shown columns changed. null restores the default columns.
  onChange: (names: string[] | null) => void
  // Field for adding label and annotation columns. Not shown if not passed.
  keys?: KeyColumnsProps
}

// Choose which columns to show in the list and their order. Shown columns are listed above and
// hidden ones below.
export function ColumnPicker({
  shown,
  available,
  onChange,
  keys,
}: ColumnPickerProps) {
  // Label and annotation columns removed after the box was opened. Removing them also removes them
  // from the table columns (available), so keep them here as hidden columns. Otherwise the pressed
  // checkbox is removed with its row and focus is lost.
  const [removed, setRemoved] = useState<string[]>([])
  const hidden = [...new Set([...available, ...removed])].filter(
    (name) => !shown.includes(name),
  )
  const id = useId()

  return (
    <>
      <ul aria-label="Columns">
        {[...shown, ...hidden].map((name, index) => {
          const at = shown.indexOf(name)
          return (
            <li key={name} className="flex h-7 items-center gap-1">
              <label
                // Column names may contain spaces, so use the position in the order for the id.
                htmlFor={`${id}-${index}`}
                className="flex min-w-0 flex-1 items-center gap-2"
              >
                <Checkbox
                  id={`${id}-${index}`}
                  checked={at >= 0}
                  // The last column cannot be hidden.
                  disabled={at >= 0 && shown.length === 1}
                  onChange={() => {
                    if (isKeyColumn(name)) setRemoved([...removed, name])
                    onChange(toggleColumn(shown, name))
                  }}
                />
                <span className="truncate" title={name}>
                  {name}
                </span>
              </label>
              {at >= 0 && (
                <>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Move ${name} up`}
                    disabled={at === 0}
                    focusableWhenDisabled
                    onClick={() => onChange(moveColumn(shown, name, -1))}
                  >
                    <ArrowUpIcon />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Move ${name} down`}
                    disabled={at === shown.length - 1}
                    focusableWhenDisabled
                    onClick={() => onChange(moveColumn(shown, name, 1))}
                  >
                    <ArrowDownIcon />
                  </Button>
                </>
              )}
            </li>
          )
        })}
      </ul>
      {keys && (
        <KeyColumnPicker
          {...keys}
          shown={shown}
          onAdd={(column) => onChange([...shown, column])}
        />
      )}
      <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
        Reset to default
      </Button>
    </>
  )
}
