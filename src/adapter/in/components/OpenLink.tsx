import { type ReactNode, useRef } from "react"
import { useFocusPanelOnRemoval } from "@/adapter/in/components/overview/focus-panel"
import { Button } from "@/adapter/in/ui/button"

// A link where the value itself is pressed. A background re-read may replace only the value or row,
// removing it.
export function OpenLink({
  label,
  open,
  title,
  children,
}: {
  // Name for screen readers. Says what pressing opens.
  label: string
  // Text shown on hover (destination of a link that opens externally).
  title?: string
  open: () => void
  children: ReactNode
}) {
  const button = useRef<HTMLButtonElement>(null)
  useFocusPanelOnRemoval(button)
  return (
    <Button
      ref={button}
      variant="link"
      size="text"
      aria-label={label}
      title={title}
      onClick={(event) => {
        // click also fires when a name is selected by dragging and released, so selecting alone
        // does not open it. Pressing by key (detail is 0) opens it.
        const selection = window.getSelection()
        const selecting =
          event.detail > 0 &&
          selection?.isCollapsed === false &&
          event.currentTarget.contains(selection.anchorNode)
        if (!selecting) open()
      }}
    >
      {children}
    </Button>
  )
}
