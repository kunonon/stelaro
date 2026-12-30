import { useState } from "react"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import { errorDetails } from "@/domain/error-text"

// Original message of a lost connection. Shown only when opened. Nothing is shown if none is
// attached.
export function ErrorDetails({
  error,
  className = "",
}: {
  error: string
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const details = errorDetails(error)
  return details === "" ? null : (
    <div className={`text-xs text-muted-foreground ${className}`}>
      <Disclosure open={open} onOpenChange={setOpen}>
        Error details
      </Disclosure>
      {open && <p className="wrap-anywhere select-text">{details}</p>}
    </div>
  )
}
