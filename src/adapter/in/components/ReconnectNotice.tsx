import { useLayoutEffect, useRef } from "react"
import { AuthOutput } from "@/adapter/in/components/AuthOutput"
import { ConnectFailureNotice } from "@/adapter/in/components/ConnectFailureNotice"
import type { LinkQuestion } from "@/adapter/in/hooks/useLinkQuestion"
import type { ReconnectState } from "@/adapter/in/hooks/useTabs"
import { Button } from "@/adapter/in/ui/button"
import type { ClientCertificate } from "@/domain/certificate"

// Band below the connection row. Shown as a result of the user's press, while reconnecting and when
// reconnecting failed. Unusable credentials (401, auth command failure) are reported in the
// connection row, not in the band.
export function ReconnectNotice({
  reconnect,
  certificate,
  now,
  link,
  onCancel,
  onDismiss,
  focusReconnect,
}: {
  reconnect: ReconnectState
  // Client certificate used by this connection.
  certificate: ClientCertificate | null
  now: number
  link: LinkQuestion
  onCancel: () => void
  onDismiss: () => void
  // Moves focus to the Reconnect button. Used when the pressed button disappears.
  focusReconnect: () => void
}) {
  // Whether focus is in the band. On success the whole band disappears and focus has nowhere to go,
  // so move to Reconnect only then (do not steal focus from a user who is outside the band).
  const focused = useRef(false)
  const latest = useRef(focusReconnect)
  useLayoutEffect(() => {
    latest.current = focusReconnect
  })
  // Move in a cleanup that runs before the element is detached.
  useLayoutEffect(
    () => () => {
      if (focused.current) latest.current()
    },
    [],
  )
  const { pending, error, output } = reconnect
  const leave = (then: () => void) => {
    focused.current = false
    then()
    focusReconnect()
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of a notice and the button acting on it, not an input component (fieldset)
    <div
      role="group"
      aria-label="Reconnect"
      onFocus={() => {
        focused.current = true
      }}
      onBlur={() => {
        focused.current = false
      }}
      className={`flex items-start gap-2 border-b px-3 py-1.5 text-sm break-words ${
        pending ? "bg-muted/60" : "bg-destructive/10"
      }`}
    >
      <div className="min-w-0 flex-1">
        {pending ? (
          <div className="flex flex-col gap-1.5">
            <p role="alert">
              Reconnecting… If the auth command waits for a login, finish it in
              the browser or terminal.
            </p>
            <AuthOutput {...output} link={link} />
          </div>
        ) : (
          error !== null && (
            <ConnectFailureNotice
              failure={error}
              prefix="Could not reconnect: "
              reconnect
              certificate={certificate}
              now={now}
              link={link}
            />
          )
        )}
      </div>
      {/* Reconnect is in the connection row, so it is not put on the failure band. The pressed
          button disappears, so move focus to Reconnect. */}
      {pending ? (
        <Button variant="outline" size="sm" onClick={() => leave(onCancel)}>
          Cancel
        </Button>
      ) : (
        <Button variant="outline" size="sm" onClick={() => leave(onDismiss)}>
          Dismiss
        </Button>
      )}
    </div>
  )
}
