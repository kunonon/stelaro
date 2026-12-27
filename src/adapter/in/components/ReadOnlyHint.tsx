import { type ReactElement, use } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import { LockIcon } from "@/adapter/in/ui/icons"

// Description shown on hovering over an operation that changes the cluster while it cannot be
// changed from that tab (readonly, or outside the writable scope).
export function ReadOnlyHint({
  readOnly,
  reason = null,
  blocked = null,
  side,
  children,
}: {
  readOnly: boolean
  // Reason it cannot be pressed even without readOnly (the destination of the creation body is
  // outside the writable scope).
  reason?: string | null
  // Reason it cannot be pressed that is unrelated to whether changes are allowed (no permission,
  // input error, waiting for a response). No lock mark is added.
  blocked?: string | null
  // Side where the description appears (same as Tooltip).
  side?: "top" | "bottom"
  // Button that gets the description. Must be a single element.
  children: ReactElement
}) {
  const lockReason = use(LockReasonContext)
  const locked = readOnly ? lockReason : reason
  return (
    <DisabledHint
      reason={locked || blocked}
      side={side}
      icon={locked ? <LockIcon className="size-3" /> : undefined}
    >
      {children}
    </DisabledHint>
  )
}
