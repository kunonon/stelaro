import { useEffect, useLayoutEffect, useRef } from "react"
import { keyLabel, keyText } from "@/adapter/in/components/key-text"
import { Button } from "@/adapter/in/ui/button"
import { ArrowLeftIcon, ArrowRightIcon } from "@/adapter/in/ui/icons"
import { keyPlaceOf, reachesLayer } from "@/adapter/in/ui/shortcut"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import { KEYS, matchesKey } from "@/domain/keys"

// "3 of 12" in the detail pane header, and buttons (‹ ›) to step to the previous or next resource
// in the list. Also with Alt+Up/Down.
export function SiblingNav({
  at,
  count,
  missing = false,
  focus,
  active,
  onStep,
}: {
  // Position of the current resource (from 0).
  at: number
  count: number
  // The current resource is no longer in the list. count includes this resource in addition to
  // those in the list.
  missing?: boolean
  // Button to receive focus on first render. Stepping with a button recreates it with the content,
  // so return to the button of the same direction.
  focus?: "previous" | "next"
  // Whether this tab is selected.
  active: boolean
  onStep: (by: 1 | -1, from: "button" | "key") => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const previous = useRef<HTMLButtonElement>(null)
  const next = useRef<HTMLButtonElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: move only once at first render
  useLayoutEffect(() => {
    if (focus) (focus === "previous" ? previous : next).current?.focus()
  }, [])
  const step = useRef(onStep)
  useLayoutEffect(() => {
    step.current = onStep
  })
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      const by = matchesKey("pane.previous", event)
        ? -1
        : matchesKey("pane.next", event)
          ? 1
          : null
      if (by === null || !root.current) return
      // While a tool pane is on top, do not move this pane behind it.
      if (!reachesLayer(root.current, event)) return
      const { except } = KEYS["pane.previous"]
      const place = keyPlaceOf(event)
      if (place && except.includes(place)) return
      event.preventDefault()
      // A held-down key advances by only one. Requests would pile up.
      if (event.repeat && except.includes("repeat")) return
      if (by < 0 ? at > 0 : at < count - 1) step.current(by, "key")
    }
    // The dialog base stops propagation of arrow keys, so receive them on the way down.
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [active, at, count])
  return (
    <div ref={root} data-sheet-skip-focus className="flex items-center gap-1">
      <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">
        {missing
          ? `Not in list, ${(count - 1).toLocaleString("en-US")} left`
          : `${(at + 1).toLocaleString("en-US")} of ${count.toLocaleString("en-US")}`}
      </span>
      {(
        [
          [-1, previous, "Previous", "pane.previous", ArrowLeftIcon, at === 0],
          [1, next, "Next", "pane.next", ArrowRightIcon, at === count - 1],
        ] as const
      ).map(([by, ref, label, key, Icon, end]) => (
        <Tooltip key={label} content={`${label} (${keyLabel(key)})`}>
          <Button
            ref={ref}
            variant="ghost"
            size="icon-sm"
            aria-label={`${label} in the list`}
            aria-keyshortcuts={keyText(key)}
            disabled={end}
            focusableWhenDisabled
            onClick={() => step.current(by, "button")}
          >
            <Icon />
          </Button>
        </Tooltip>
      ))}
    </div>
  )
}
