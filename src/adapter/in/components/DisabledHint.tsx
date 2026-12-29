import { type ReactElement, type ReactNode, useId } from "react"
import { Tooltip } from "@/adapter/in/ui/tooltip"

// Reason shown when hovering a disabled operation. Operation buttons are not removed but disabled
// (with focusableWhenDisabled) and wrapped in this. Keep them wrapped even while reason is empty
// and just do not show it (so that toggling does not recreate the button, keeping focus).
export function DisabledHint({
  reason,
  icon,
  side,
  children,
}: {
  // Empty or null if it can be pressed.
  reason: string | null
  icon?: ReactNode
  // Side on which the description appears (same as Tooltip).
  side?: "top" | "bottom"
  // Button that gets the description. A single element.
  children: ReactElement
}) {
  const hintId = useId()
  return (
    <>
      {/* The content of a Tooltip is not conveyed to assistive technology, so also link the same
          text with aria-describedby. */}
      <Tooltip
        disabled={!reason}
        side={side}
        aria-describedby={reason ? hintId : undefined}
        content={
          <span className="flex items-center gap-1.5">
            {icon}
            {reason}
          </span>
        }
      >
        {children}
      </Tooltip>
      {reason && (
        <span id={hintId} className="sr-only">
          {reason}
        </span>
      )}
    </>
  )
}
