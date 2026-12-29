import { keyLabel, keyText } from "@/adapter/in/components/key-text"
import { Button } from "@/adapter/in/ui/button"
import { ChevronLeftIcon, ChevronRightIcon } from "@/adapter/in/ui/icons"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import type { KeyOs } from "@/domain/keys"

// Names of the back and forward destinations. null if none.
export interface HistoryEnds {
  back: string | null
  forward: string | null
}

// Back and forward buttons for the places viewed, at the left end of the connection row. They show
// the destination names.
export function HistoryButtons({
  back,
  forward,
  os,
  onMove,
}: HistoryEnds & {
  os: KeyOs | null
  onMove: (by: 1 | -1) => void
}) {
  return (
    <div className="-ml-1 flex shrink-0">
      {(
        [
          [-1, "Go back", back, "app.back", ChevronLeftIcon],
          [1, "Go forward", forward, "app.forward", ChevronRightIcon],
        ] as const
      ).map(([by, name, to, key, Icon]) => {
        const label = to === null ? name : `${name} to ${to}`
        const keys = keyText(key, os)
        return (
          <Tooltip
            key={name}
            className="wrap-anywhere"
            content={keys ? `${label} (${keyLabel(key, os)})` : label}
          >
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={label}
              aria-keyshortcuts={keys || undefined}
              disabled={to === null}
              focusableWhenDisabled
              onClick={() => onMove(by)}
            >
              <Icon />
            </Button>
          </Tooltip>
        )
      })}
    </div>
  )
}
