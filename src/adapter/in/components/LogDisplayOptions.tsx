import { useId } from "react"
import {
  LOG_TIME_LABELS,
  type LogViewOptions,
} from "@/adapter/in/components/log-view-options"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { Popover } from "@/adapter/in/ui/popover"
import { LOG_TIMES } from "@/domain/settings"

// Choose how log lines look. The choices remain in the settings, except Pod events and Changes from
// this app.
export function LogDisplayOptions({
  options,
  namesLabel,
  onOpenChange,
  onChange,
}: {
  options: LogViewOptions
  // Name of the option for the name prefixed to lines ("Pod names" and so on). Selectable only when
  // showing them together.
  namesLabel: string | null
  // The box was opened or closed. Opening is reported before the appearance is changed.
  onOpenChange: (open: boolean) => void
  onChange: (options: LogViewOptions) => void
}) {
  const id = useId()
  const toggles = [
    ...(namesLabel ? [{ key: "podNames", label: namesLabel } as const] : []),
    { key: "wrap", label: "Wrap lines" } as const,
    { key: "separators", label: "Line separators" } as const,
    { key: "events", label: "Pod events" } as const,
    { key: "ownChanges", label: "Changes from this app" } as const,
  ]
  return (
    <Popover
      label="Log display"
      align="end"
      onOpenChange={onOpenChange}
      trigger={
        <Button variant="outline" size="xs">
          Display
          <ChevronDownIcon />
        </Button>
      }
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">Timestamps</span>
        <NativeSelect
          size="sm"
          aria-label="Timestamps"
          value={options.timestamps}
          onChange={(event) => {
            const timestamps = LOG_TIMES.find(
              (time) => time === event.currentTarget.value,
            )
            if (timestamps) onChange({ ...options, timestamps })
          }}
        >
          {LOG_TIMES.map((time) => (
            <NativeSelectOption key={time} value={time}>
              {LOG_TIME_LABELS[time]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {toggles.map((toggle) => (
        <div key={toggle.key} className="flex items-center gap-2">
          <Checkbox
            id={`${id}-${toggle.key}`}
            // Only ownChanges can be omitted, and omitting it is the same as true.
            checked={options[toggle.key] ?? true}
            onChange={() =>
              onChange({
                ...options,
                [toggle.key]: !(options[toggle.key] ?? true),
              })
            }
          />
          <label htmlFor={`${id}-${toggle.key}`}>{toggle.label}</label>
        </div>
      ))}
    </Popover>
  )
}
