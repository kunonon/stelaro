import { useLayoutEffect, useRef, useState } from "react"
import { Tooltip } from "@/adapter/in/ui/tooltip"

export interface Bar {
  // A bar of 0 cannot be pressed.
  value: number
  // The accessible name and the description on hover.
  label: string
  // Puts a caution mark above the bar.
  marked?: boolean
}

// A short bar chart of pressable bars side by side. Only one is a Tab stop, and the left and right
// arrows and Home and End move between bars.
// Bars are not recreated by position, so the focused element does not disappear until the number of
// bars decreases.
export function BarStrip({
  label,
  bars,
  onPick,
}: {
  // The name of the set.
  label: string
  bars: readonly Bar[]
  onPick: (index: number) => void
}) {
  const strip = useRef<HTMLDivElement>(null)
  // The position of the focused bar. null if none inside.
  const focused = useRef<number | null>(null)
  const [chosen, setChosen] = useState<number | null>(null)
  const max = Math.max(1, ...bars.map((bar) => bar.value))
  const usable = bars.flatMap((bar, at) => (bar.value > 0 ? [at] : []))
  // The bar that is the Tab stop. If the previous stop becomes unusable, the last bar.
  const stop =
    chosen !== null && usable.includes(chosen)
      ? chosen
      : (usable[usable.length - 1] ?? -1)
  const move = (to: number | undefined) => {
    if (to === undefined) return
    const button = strip.current?.children[to]
    if (button instanceof HTMLElement) button.focus()
    setChosen(to)
  }
  // If the focused bar disappears because the count decreased, or becomes empty, move to the last
  // bar.
  useLayoutEffect(() => {
    const at = focused.current
    if (at !== null && !usable.includes(at)) move(usable[usable.length - 1])
  })
  return (
    <div
      ref={strip}
      role="toolbar"
      aria-label={label}
      className="flex h-6 min-w-0 flex-1 items-stretch gap-px"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          focused.current = null
      }}
    >
      {bars.map((bar, at) => (
        <Tooltip
          // biome-ignore lint/suspicious/noArrayIndexKey: do not recreate the focused element when rows arrive and the contents change
          key={at}
          content={bar.label}
          disabled={bar.value === 0}
        >
          <button
            type="button"
            aria-label={bar.label}
            aria-hidden={bar.value === 0 ? true : undefined}
            disabled={bar.value === 0}
            tabIndex={at === stop ? 0 : -1}
            className="relative flex min-w-0 flex-1 cursor-pointer items-end rounded-xs pt-1.5 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:hover:bg-transparent"
            onFocus={() => {
              focused.current = at
              setChosen(at)
            }}
            onClick={() => onPick(at)}
            onKeyDown={(event) => {
              const here = usable.indexOf(at)
              const to =
                event.key === "ArrowLeft"
                  ? usable[here - 1]
                  : event.key === "ArrowRight"
                    ? usable[here + 1]
                    : event.key === "Home"
                      ? usable[0]
                      : event.key === "End"
                        ? usable[usable.length - 1]
                        : null
              if (to === null) return
              event.preventDefault()
              move(to)
            }}
          >
            {/* The height is a ratio of what remains after the top padding. Even the tallest bar
                leaves a gap below the mark above. */}
            <span
              className="w-full bg-muted-foreground"
              // The height is at least 2px so that a bar of only one line is visible.
              style={{
                height: bar.value ? `max(2px, ${(bar.value / max) * 100}%)` : 0,
              }}
            />
            {bar.marked && (
              <span
                data-slot="bar-mark"
                className="absolute inset-x-0 top-0 h-1 bg-destructive"
              />
            )}
          </button>
        </Tooltip>
      ))}
    </div>
  )
}
