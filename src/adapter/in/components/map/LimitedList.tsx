import { type ReactNode, useState } from "react"
import { PanelButton } from "@/adapter/in/components/map/PanelButton"

// A list that shows only the first limit items, with a button to open the rest. render returns an
// li.
export function LimitedList<T>({
  items,
  limit,
  noun = "",
  of,
  className,
  render,
}: {
  items: readonly T[]
  limit: number
  // How the rest is counted (the rules in "Show 7 more rules"). "Show 7 more" if absent.
  noun?: string
  // What the list is of (a peer or policy name). Buttons with the same text are listed, so it is
  // added to the accessible name.
  of: string
  className?: string
  render: (item: T) => ReactNode
}) {
  const [all, setAll] = useState(false)
  const rest = items.length - limit
  const label = all
    ? "Show fewer"
    : `Show ${rest} more${noun && ` ${noun}${rest === 1 ? "" : "s"}`}`
  return (
    <>
      <ul className={className}>
        {(all ? items : items.slice(0, limit)).map(render)}
      </ul>
      {rest > 0 && (
        <PanelButton
          variant="ghost"
          size="xs"
          className="self-start text-muted-foreground"
          aria-expanded={all}
          aria-label={`${label}: ${of}`}
          onClick={() => setAll(!all)}
        >
          {label}
        </PanelButton>
      )}
    </>
  )
}
