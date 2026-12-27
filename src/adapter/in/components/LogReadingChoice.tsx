import { useId } from "react"
import type { LogReading } from "@/adapter/in/components/log-view-options"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"

const READINGS: readonly LogReading[] = ["latest", "from", "previous"]

// Choice of how to read logs. The time input appears only when From a time is chosen.
export function LogReadingChoice({
  value,
  previousAvailable,
  withoutStart = false,
  utc,
  text,
  invalid,
  canRead,
  onChange,
  onTextChange,
  onRead,
}: {
  value: LogReading
  // Whether any of the chosen containers has a previous run.
  previousAvailable: boolean
  // Whether this is a screen where the start time cannot be chosen (reads only a just-created Pod).
  withoutStart?: boolean
  // Whether a time written without a time zone is read as UTC.
  utc: boolean
  text: string
  invalid: boolean
  canRead: boolean
  onChange: (reading: LogReading) => void
  onTextChange: (text: string) => void
  onRead: () => void
}) {
  const id = useId()
  const labels: Record<LogReading, string> = {
    latest: "Latest",
    from: "From a time",
    previous: previousAvailable ? "Previous run" : "Previous run (no restarts)",
  }
  return (
    <>
      <NativeSelect
        size="sm"
        aria-label="Log range"
        // If it widened to fit the long name for when there is no previous run, the bar would wrap.
        className="w-36"
        title={
          value === "previous"
            ? "The container run before the last restart (kubectl logs --previous)"
            : undefined
        }
        value={value}
        onChange={(event) => {
          const reading = READINGS.find(
            (reading) => reading === event.currentTarget.value,
          )
          if (reading) onChange(reading)
        }}
      >
        {READINGS.filter(
          (reading) => !(withoutStart && reading === "from"),
        ).map((reading) => (
          <NativeSelectOption
            key={reading}
            value={reading}
            disabled={reading === "previous" && !previousAvailable}
          >
            {labels[reading]}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {value === "from" && (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (canRead) onRead()
          }}
        >
          <label htmlFor={id} className="text-sm text-muted-foreground">
            {utc ? "Start (UTC)" : "Start"}
          </label>
          <Input
            id={id}
            value={text}
            placeholder="15m, 10:30"
            title="A time ago (15m, 2h), a time of day (10:30), or a date and time (2026-12-23 10:30)"
            aria-invalid={invalid || undefined}
            autoComplete="off"
            spellCheck={false}
            className="h-7 w-36"
            onChange={(event) => onTextChange(event.currentTarget.value)}
          />
          <Button
            type="submit"
            size="xs"
            variant="outline"
            disabled={!canRead || text.trim() === ""}
          >
            Read
          </Button>
        </form>
      )}
    </>
  )
}
