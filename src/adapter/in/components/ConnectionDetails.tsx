import { type ReactNode, type RefObject, useRef, useState } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import type { ConnectionDetail } from "@/adapter/in/hooks/useConnectionMenu"
import type { IdentityState } from "@/adapter/in/hooks/useIdentity"
import { Button } from "@/adapter/in/ui/button"
import { Popover } from "@/adapter/in/ui/popover"
import { errorMessage, errorText } from "@/domain/error-text"

const TONES = { warning: "text-warning", destructive: "text-destructive" }

// Popover collecting what can be read and copied about the connection. Opened from the connection
// name menu.
export function ConnectionDetails({
  open,
  anchor,
  details,
  identity,
  onCopy,
  onClose,
  children,
}: {
  open: boolean
  // Anchor for positioning the popover (the connection name).
  anchor: RefObject<HTMLElement | null>
  details: ConnectionDetail[]
  identity: IdentityState
  onCopy: (text: string) => Promise<void>
  onClose: () => void
  // What is placed after the rows.
  children?: ReactNode
}) {
  // The identity is inserted above later, so putting initial focus on an action would start from a
  // row midway.
  const title = useRef<HTMLHeadingElement>(null)
  // Result of the copy pressed last.
  const [notice, setNotice] = useState("")
  const copy = async ({ label, value }: ConnectionDetail) => {
    setNotice("")
    try {
      await onCopy(value)
      setNotice(`Copied ${label}`)
    } catch (cause) {
      setNotice(`Could not copy to the clipboard: ${errorMessage(cause)}`)
    }
  }
  return (
    <Popover
      label="Connection Details"
      open={open}
      anchor={anchor}
      align="start"
      initialFocus={title}
      className="w-96 gap-2 p-3"
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      onClosed={() => setNotice("")}
    >
      <h2
        ref={title}
        tabIndex={-1}
        className="text-sm font-medium outline-none"
      >
        Connection Details
      </h2>
      {identity.loading && <Loading label="Reading your identity…" />}
      {identity.note && (
        <p className="text-muted-foreground">{identity.note}</p>
      )}
      {identity.error && (
        <div className="flex flex-col items-start gap-1">
          <p role="alert" className="wrap-anywhere text-destructive">
            {`Could not read your identity: ${errorText(identity.error)}`}
          </p>
          <Button variant="outline" size="xs" onClick={identity.onRetry}>
            Try again
          </Button>
        </div>
      )}
      <dl className="flex flex-col gap-2 empty:hidden">
        {details.map((detail) => (
          <div key={detail.label} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <dt className="text-xs text-muted-foreground">{detail.label}</dt>
              {/* Values with several entries, such as Groups, are one per line. */}
              <dd
                className={`wrap-anywhere whitespace-pre-line ${detail.tone ? TONES[detail.tone] : ""}`}
              >
                {detail.value}
              </dd>
            </div>
            <dd>
              <Button
                variant="outline"
                size="xs"
                aria-label={`Copy ${detail.label}`}
                onClick={() => void copy(detail)}
              >
                Copy
              </Button>
            </dd>
          </div>
        ))}
      </dl>
      {/* Live regions inserted later are often not announced, so always render the element. */}
      <p role="status" className="text-xs text-muted-foreground empty:sr-only">
        {notice}
      </p>
      {children}
    </Popover>
  )
}
