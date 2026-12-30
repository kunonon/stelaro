import {
  ColumnPicker,
  type ColumnPickerProps,
} from "@/adapter/in/components/ColumnPicker"
import { ROW_DENSITY_LABELS } from "@/adapter/in/components/row-density"
import { Button } from "@/adapter/in/ui/button"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { Popover } from "@/adapter/in/ui/popover"
import { isRowDensity, ROW_DENSITIES, type RowDensity } from "@/domain/resource"

export interface DisplayOptionsProps {
  rowDensity: RowDensity
  onRowDensityChange: (density: RowDensity) => void
  // Column selection. Not passed until the list has been read, because the selectable columns are
  // unknown.
  columns?: ColumnPickerProps
}

// Choose how the list looks (row height, columns shown and their order).
export function DisplayOptions({
  rowDensity,
  onRowDensityChange,
  columns,
}: DisplayOptionsProps) {
  return (
    <Popover
      label="Display"
      align="end"
      trigger={
        <Button variant="outline" size="sm">
          Display
          <ChevronDownIcon />
        </Button>
      }
    >
      {/* With many columns the bottom overflows the frame, so put row height first. */}
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">Row height</span>
        <NativeSelect
          size="sm"
          aria-label="Row height"
          value={rowDensity}
          onChange={(event) => {
            const next = event.currentTarget.value
            if (isRowDensity(next)) onRowDensityChange(next)
          }}
        >
          {ROW_DENSITIES.map((density) => (
            <NativeSelectOption key={density} value={density}>
              {ROW_DENSITY_LABELS[density]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {columns && (
        <>
          <span aria-hidden="true" className="mt-1 font-medium">
            Columns
          </span>
          <ColumnPicker {...columns} />
        </>
      )}
    </Popover>
  )
}
