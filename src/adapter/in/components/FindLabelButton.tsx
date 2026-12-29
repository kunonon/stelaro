import { useRef } from "react"
import { useFocusPanelOnRemoval } from "@/adapter/in/components/overview/focus-panel"
import { Button } from "@/adapter/in/ui/button"
import { SearchIcon } from "@/adapter/in/ui/icons"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import type { Label } from "@/domain/row-labels"

// Button next to a label value in the overview that searches for resources with the same label. The
// value text is not made a button, so that it can be selected and copied.
export function FindLabelButton({
  label,
  onFind,
}: {
  label: Label
  onFind: (label: Label) => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  useFocusPanelOnRemoval(button)
  const name = `Find resources with ${label.key}${label.value && `=${label.value}`}`
  return (
    <Tooltip content={name}>
      <Button
        ref={button}
        variant="ghost"
        size="icon-xs"
        className="-my-1 ml-1 align-middle"
        aria-label={name}
        onClick={() => onFind(label)}
      >
        <SearchIcon />
      </Button>
    </Tooltip>
  )
}
