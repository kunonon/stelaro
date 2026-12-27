import { useState } from "react"
import {
  failureName,
  keptText,
  refusalsText,
} from "@/adapter/in/components/scope-notes"
import { Button } from "@/adapter/in/ui/button"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import type { SearchFailure } from "@/domain/namespace-scope"
import { NOT_RETRIED } from "@/domain/read-note"

// Kinds that could not be searched for lack of permission. For a user with narrow permissions, most
// discovered kinds fall here, so show only the count on one line, and show names and reasons when
// opened, within a fixed height (so as not to push the found rows off the screen).
export function SearchRefusals({
  failures,
  onShowIdentity,
  below = false,
}: {
  failures: readonly SearchFailure[]
  // Opens this connection's identity (Connection Details).
  onShowIdentity?: () => void
  // Placed below the results.
  below?: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <div
      className={`shrink-0 px-3 py-1 text-xs text-muted-foreground ${below ? "border-t" : "border-b"}`}
    >
      <div className="flex flex-wrap items-center gap-x-2">
        <Disclosure open={open} onOpenChange={setOpen}>
          {refusalsText(failures)}
        </Disclosure>
        <span>{NOT_RETRIED}</span>
        {onShowIdentity && (
          <Button variant="link" size="text" onClick={onShowIdentity}>
            Connection Details…
          </Button>
        )}
      </div>
      {open && (
        <ul
          aria-label="Kinds that could not be listed"
          // Make it scrollable by key too.
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrolling region
          tabIndex={0}
          className="mt-1 max-h-48 overflow-auto rounded-sm pl-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {failures.map((failure) => (
            <li key={failureName(failure)} className="break-words py-0.5">
              <span className="text-foreground">{failureName(failure)}</span>:{" "}
              {failure.reason}
              {keptText(failure)}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
