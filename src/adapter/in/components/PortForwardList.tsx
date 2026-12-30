import { useLayoutEffect, useRef, useState } from "react"
import { ErrorDetails } from "@/adapter/in/components/ErrorDetails"
import { LeavingButton } from "@/adapter/in/components/forwards/LeavingButton"
import { SavedForwards } from "@/adapter/in/components/forwards/SavedForwards"
import type { SavedForwardsView } from "@/adapter/in/hooks/useSavedForwards"
import { Button } from "@/adapter/in/ui/button"
import { DropdownMenu, DropdownMenuItem } from "@/adapter/in/ui/dropdown-menu"
import { ExternalLinkIcon, PortForwardIcon } from "@/adapter/in/ui/icons"
import { Popover } from "@/adapter/in/ui/popover"
import { errorMessage } from "@/domain/error-text"
import { plural } from "@/domain/plural"
import {
  forwardText,
  forwardUrl,
  type PortForward,
  targetText,
  type UrlScheme,
} from "@/domain/port-forward"

interface PortForwardListProps {
  forwards: PortForward[]
  // If passed, each row also shows the cluster name and namespace (used in the list of all
  // clusters).
  contextOf?: (connectionId: string) => string
  // Host name that differs per environment. null if none.
  hostOf: (forward: PortForward) => string | null
  onOpen: (url: string) => void
  onStop: (forward: PortForward) => void
  // Whether it is saved with its current local port.
  isSaved: (forward: PortForward) => boolean
  onSave: (forward: PortForward) => void
}

const SCHEMES: UrlScheme[] = ["http", "https"]

// List of running port forwards, with open-in-browser and stop buttons. Some ports listen with
// HTTPS and the scheme cannot be reliably determined from the port, so let the user choose in the
// open button's menu.
export function PortForwardList({
  forwards,
  contextOf,
  hostOf,
  onOpen,
  onStop,
  isSaved,
  onSave,
}: PortForwardListProps) {
  const urlsOf = (forward: PortForward) => {
    const host = hostOf(forward)
    return [undefined, ...(host ? [host] : [])].flatMap((name) =>
      SCHEMES.map((scheme) => forwardUrl(forward, scheme, name)),
    )
  }
  return (
    <ul aria-label="Port forwards" className="flex flex-col divide-y">
      {forwards.map((forward) => (
        <li
          key={forward.id}
          tabIndex={-1}
          className="flex flex-wrap items-center gap-2 py-1.5 text-sm outline-none first:pt-0 last:pb-0"
        >
          {/* In a narrow popover, move the actions to the lower tier and do not wrap the Pod
              name. */}
          <div className={contextOf ? "basis-full" : "min-w-48 flex-1"}>
            {contextOf && (
              // Wrap rather than truncate so that the namespace is not cut off by a long context
              // name.
              <p className="text-xs wrap-anywhere text-muted-foreground">
                {contextOf(forward.connectionId)} · {forward.namespace}
              </p>
            )}
            <p className="font-mono wrap-anywhere">
              127.0.0.1:{forward.localPort} → {forwardText(forward)}
            </p>
            <p className="text-xs text-muted-foreground">
              {forward.tcpConnections === 1
                ? "1 connection"
                : `${forward.tcpConnections} connections`}
            </p>
            {forward.error && (
              <p className="text-xs break-words text-destructive">
                {errorMessage(forward.error)}
              </p>
            )}
            {/* Past failures. Shown unobtrusively, separate from the current status (red). If
                there is error, do not repeat the same text. */}
            {forward.failures > 0 && (
              <p className="text-xs break-words text-muted-foreground">
                {forward.error
                  ? plural(forward.failures, "failed connection")
                  : `${plural(forward.failures, "failed connection")}. Last: ${errorMessage(forward.lastFailure)}`}
              </p>
            )}
            <ErrorDetails error={forward.error ?? forward.lastFailure ?? ""} />
          </div>
          <DropdownMenu
            align="end"
            trigger={
              <Button
                variant="outline"
                size="xs"
                aria-label={`Open in browser 127.0.0.1:${forward.localPort}`}
              >
                <ExternalLinkIcon />
                Open in browser
              </Button>
            }
          >
            {urlsOf(forward).map((url) => (
              <DropdownMenuItem
                key={url}
                className="font-mono wrap-anywhere"
                onSelect={() => onOpen(url)}
              >
                {url}
              </DropdownMenuItem>
            ))}
          </DropdownMenu>
          <Button
            variant="ghost"
            size="xs"
            aria-label={`${isSaved(forward) ? "Saved" : "Save"} ${targetText(forward)} on local port ${forward.localPort}`}
            disabled={isSaved(forward)}
            focusableWhenDisabled
            onClick={() => onSave(forward)}
          >
            {isSaved(forward) ? "Saved" : "Save"}
          </Button>
          <LeavingButton
            to="next"
            variant="ghost"
            size="xs"
            aria-label={`Stop 127.0.0.1:${forward.localPort}`}
            onClick={() => onStop(forward)}
          >
            Stop
          </LeavingButton>
        </li>
      ))}
    </ul>
  )
}

// Button with the count of running port forwards, placed in the status bar. Pressing it shows the
// list across all clusters and the saved ones. Not shown if there are none at all and nothing is
// saved. However, when the list cannot be read, show that so it is not mistaken for 0, and when the
// last one is stopped from the list, keep it until closing finishes so as not to remove the anchor
// of the open list.
export function PortForwardsButton({
  error,
  unreadable,
  saved,
  onGone,
  onForwardToHost,
  ...list
}: PortForwardListProps & {
  // Saved forwards of all connected clusters.
  saved: SavedForwardsView
  // Why the list cannot be read, or the reason of the last failed operation. Empty if none.
  error: string
  // Whether the list cannot be read.
  unreadable: boolean
  // The item disappeared while it had focus. The caller decides where focus moves.
  onGone: () => void
  // Opens the tool that starts a forward to a host reachable from the cluster. null if it cannot be
  // opened.
  onForwardToHost: (() => void) | null
}) {
  const count = list.forwards.length
  const [open, setOpen] = useState(false)
  // From opening until the closing animation finishes.
  const [kept, setKept] = useState(false)
  const failing = list.forwards.filter(({ error }) => error !== null).length
  const stored = saved.rows.length
  const shown = count > 0 || stored > 0 || unreadable || kept
  // Whether focus is in the list or on the open button (the list is rendered in a Portal, but React
  // events arrive here).
  const focused = useRef(false)
  const latestOnGone = useRef(onGone)
  latestOnGone.current = onGone
  useLayoutEffect(() => {
    if (shown || !focused.current) return
    focused.current = false
    latestOnGone.current()
  }, [shown])
  // Stopping the last one removes the pressed Stop and focus has nowhere to go. Left as is, the
  // next Escape would close not only the list but also the detail pane behind it, so move focus to
  // the text in the list.
  const focusIfLost = (text: HTMLParagraphElement | null) => {
    if (focused.current && document.activeElement === document.body)
      text?.focus()
  }
  if (!shown) return null
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: accepts no operation; only watches focus moving in and out inside
    <span
      className="contents"
      onFocus={() => {
        focused.current = true
      }}
      onBlur={() => {
        focused.current = false
      }}
    >
      <Popover
        label="Port forwards"
        align="end"
        className="flex max-h-[70vh] w-120 max-w-[90vw] flex-col gap-3 overflow-y-auto"
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) setKept(true)
        }}
        onClosed={() => setKept(false)}
        trigger={
          <Button variant="ghost" size="xs">
            <PortForwardIcon />
            {count === 0 && unreadable
              ? "Port forwards unavailable"
              : count === 0 && stored > 0
                ? plural(stored, "saved forward")
                : `${plural(count, "port forward")}${failing > 0 ? `, ${failing} failing` : ""}`}
          </Button>
        }
      >
        {error && (
          <p role="alert" className="text-xs break-words text-destructive">
            {error}
          </p>
        )}
        {count > 0 ? (
          <PortForwardList {...list} />
        ) : (
          // When it cannot be read, do not say there are none.
          !unreadable && (
            <p
              ref={focusIfLost}
              tabIndex={-1}
              className="text-muted-foreground outline-none"
            >
              No port forwards
            </p>
          )
        )}
        <SavedForwards {...saved} clusters />
        {onForwardToHost && (
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => {
              setOpen(false)
              onForwardToHost()
            }}
          >
            Forward to a host…
          </Button>
        )}
      </Popover>
    </span>
  )
}
