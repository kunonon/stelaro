import { useId, useState } from "react"
import { clockTime } from "@/adapter/in/components/date-time"
import {
  deadlineText,
  leftText,
  untilAt,
} from "@/adapter/in/components/write-access-time"
import { Button } from "@/adapter/in/ui/button"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"
import { Input } from "@/adapter/in/ui/input"
import { Popover } from "@/adapter/in/ui/popover"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import {
  scopeNamespace,
  type WriteAccess,
  type WriteScope,
} from "@/domain/write-access"

const MINUTE = 60_000

type Limit = "none" | "30m" | "1h" | "clock"

const DURATIONS: Partial<Record<Limit, number>> = {
  "30m": 30 * MINUTE,
  "1h": 60 * MINUTE,
}

interface WriteAccessMenuProps {
  access: WriteAccess
  // The current time. Used to draw the remaining duration and the end time.
  now: number
  // While a switch request is in flight, or while the value cannot be read
  disabled: boolean
  // The namespace offered as a scope choice. Uses the value at the moment of opening and does not
  // change while open.
  suggest: () => string
  onChange: (access: WriteAccess) => void
}

// The ▾ next to the Read-only button. Choose the writable scope (one namespace or everything) and
// the expiry to make it Writable.
// While Writable, only the expiry can be changed (to choose the scope again, switch back to
// Read-only first).
export function WriteAccessMenu({
  access,
  now,
  disabled,
  suggest,
  onChange,
}: WriteAccessMenuProps) {
  const [open, setOpen] = useState(false)
  const label = "Limit where and how long this tab can make changes"
  return (
    <Popover
      label={label}
      align="end"
      className="w-80 gap-3 p-3"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Tooltip content={label}>
          <Button
            variant="ghost"
            size="icon-sm"
            className="w-5 text-muted-foreground"
            aria-label={label}
            disabled={disabled}
            focusableWhenDisabled
          >
            <ChevronDownIcon />
          </Button>
        </Tooltip>
      }
    >
      <WriteAccessForm
        access={access}
        now={now}
        suggest={suggest}
        onChange={(next) => {
          setOpen(false)
          onChange(next)
        }}
      />
    </Popover>
  )
}

// The content of the popover. Recreated every time it opens.
function WriteAccessForm({
  access,
  now,
  suggest,
  onChange,
}: Omit<WriteAccessMenuProps, "disabled">) {
  const [namespace] = useState(suggest)
  const writable = access.kind === "writable" ? access : null
  const only = scopeNamespace(access)
  const [scope, setScope] = useState<WriteScope>(
    writable?.scope ?? { kind: "namespace", name: namespace },
  )
  const [limit, setLimit] = useState<Limit>(writable?.until ? "clock" : "none")
  // The initial value of the time field. WebKitGTK draws an empty time field as "12:30 PM", which
  // looks filled in, so the field is never shown empty.
  const [initial] = useState(() =>
    clockTime(writable?.until ?? now + 60 * MINUTE),
  )
  const [clock, setClock] = useState(initial)
  // If untouched, keep the current expiry as is (so that an expiry later than the next day, or its
  // seconds, is not lost)
  const kept = clock === initial ? writable?.until : null
  const untilFrom = (from: number): number | null => {
    const duration = DURATIONS[limit]
    if (duration !== undefined) return from + duration
    return limit === "clock" ? (kept ?? untilAt(clock, from)) : null
  }
  const until = untilFrom(now)
  const incomplete = limit === "clock" && until === null
  const scopeId = useId()
  const limitId = useId()
  const choice = (
    pressed: boolean,
    text: string,
    onClick: () => void,
    title?: string,
  ) => (
    <Button
      variant={pressed ? "secondary" : "outline"}
      size="sm"
      aria-pressed={pressed}
      title={title}
      className="max-w-full min-w-0"
      onClick={onClick}
    >
      <span className="truncate">{text}</span>
    </Button>
  )
  return (
    <>
      <div>
        <p id={scopeId} className="mb-1 font-medium">
          Can change
        </p>
        {writable ? (
          <p className="text-muted-foreground wrap-anywhere">
            {`${only === null ? "All namespaces" : `Only ${only}`}. To choose something else, make this tab read-only first.`}
          </p>
        ) : (
          // biome-ignore lint/a11y/useSemanticElements: a group of toggle buttons, not a set of form inputs (fieldset)
          <div
            role="group"
            aria-labelledby={scopeId}
            className="flex flex-wrap gap-1.5"
          >
            {choice(
              scope.kind === "namespace",
              `Only ${namespace}`,
              () => setScope({ kind: "namespace", name: namespace }),
              namespace,
            )}
            {choice(scope.kind === "all", "All namespaces", () =>
              setScope({ kind: "all" }),
            )}
          </div>
        )}
        {scope.kind === "namespace" && (
          <p className="mt-1 text-xs text-muted-foreground">
            Commands run in a shell are not limited to this namespace.
          </p>
        )}
      </div>
      <div>
        <p id={limitId} className="mb-1 font-medium">
          Time limit
        </p>
        {/* biome-ignore lint/a11y/useSemanticElements: same as above */}
        <div
          role="group"
          aria-labelledby={limitId}
          className="flex flex-wrap items-center gap-1.5"
        >
          {choice(limit === "none", "No limit", () => setLimit("none"))}
          {choice(limit === "30m", "30 min", () => setLimit("30m"))}
          {choice(limit === "1h", "1 hour", () => setLimit("1h"))}
          {choice(limit === "clock", "Until", () => setLimit("clock"))}
          {limit === "clock" && (
            <Input
              type="time"
              aria-label="End time"
              className="h-7 w-28"
              value={clock}
              onChange={(event) => setClock(event.target.value)}
            />
          )}
        </div>
        <p role="status" className="mt-1 text-xs text-muted-foreground">
          {incomplete
            ? "Enter the end time as HH:MM."
            : until !== null &&
              `Ends ${deadlineText(until, now)} (in ${leftText(until, now)}). This tab then becomes read-only, and open shells and uploads stop. Unsaved YAML stays.`}
        </p>
      </div>
      <Button
        variant={writable ? "default" : "destructive"}
        size="sm"
        className="self-end"
        disabled={incomplete}
        focusableWhenDisabled
        onClick={() =>
          onChange({
            kind: "writable",
            scope: writable?.scope ?? scope,
            // The chosen duration is counted from the moment of the press
            until: untilFrom(Date.now()),
          })
        }
      >
        {writable ? "Change time limit" : "Make writable"}
      </Button>
    </>
  )
}
