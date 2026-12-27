import { type ReactNode, useRef } from "react"
import { useFocusPanelOnRemoval } from "@/adapter/in/components/overview/focus-panel"
import { Button } from "@/adapter/in/ui/button"

// A button that moves from the overview to another tab or section, and one that shows the rest of a
// table. Only this button can be removed while the section stays, for example when just that
// container recovers.
export function JumpButton(props: {
  "aria-label"?: string
  onClick: () => void
  // Focus is kept even while disabled
  disabled?: boolean
  children: ReactNode
}) {
  const button = useRef<HTMLButtonElement>(null)
  useFocusPanelOnRemoval(button)
  return (
    <Button
      ref={button}
      variant="outline"
      size="xs"
      focusableWhenDisabled
      {...props}
    />
  )
}
