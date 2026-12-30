import { useEffect, useRef } from "react"
import { ErrorDetails } from "@/adapter/in/components/ErrorDetails"
import { TerminalNotifyButton } from "@/adapter/in/components/TerminalNotifyButton"
import type { TerminalPanelView } from "@/adapter/in/components/TerminalPanel"
import { terminalStatusLine } from "@/adapter/in/components/terminal-text"
import type { TerminalStatus } from "@/adapter/in/hooks/useTerminals"
import { Button } from "@/adapter/in/ui/button"
import { Terminal } from "@/adapter/in/ui/terminal"

// Terminal moved to the bottom area. The area is low, so the status text and actions are on one
// line.
export function DockedTerminal({
  status,
  text,
  openLabel,
  onOpen,
  onRemove,
  screen,
  colorScheme,
  onClose,
  clipboardKeys,
  onCopy,
  onPaste,
  onLink,
  notice,
  error,
  notifying,
  onNotifyToggle,
}: Omit<TerminalPanelView, "onDock"> & {
  status: TerminalStatus
  // Status text.
  text: string
  // Opens the resource the terminal was opened on in the detail pane.
  openLabel: string
  onOpen: () => void
  // Removes an ended terminal from the bottom area.
  onRemove: () => void
}) {
  // Right after moving and once connected, allow typing immediately.
  useEffect(() => {
    if (status === "open") screen.focus()
  }, [status, screen])
  const over = status === "ended"
  // Disconnect turns into Close when it ends. Make both the same element so that focus is not lost.
  const last = useRef<HTMLButtonElement>(null)
  return (
    <>
      <div className="flex items-start gap-2 border-b px-3 py-1">
        <p
          role="status"
          className="min-w-0 flex-1 self-center text-xs break-words text-muted-foreground"
        >
          {terminalStatusLine(status, text, notice)}
        </p>
        {status === "open" && (
          <TerminalNotifyButton
            size="xs"
            notifying={notifying}
            onToggle={onNotifyToggle}
          />
        )}
        <Button variant="outline" size="xs" onClick={onOpen}>
          {openLabel}
        </Button>
        <Button
          ref={last}
          variant="ghost"
          size="xs"
          onClick={over ? onRemove : onClose}
        >
          {over ? "Close terminal" : "Disconnect"}
        </Button>
      </div>
      <ErrorDetails error={error} className="border-b px-3 py-1" />
      <Terminal
        screen={screen}
        role="group"
        aria-label="Terminal"
        className="flex-1"
        colorScheme={colorScheme}
        onLeave={() => last.current?.focus()}
        onLink={onLink}
        clipboard={
          clipboardKeys === null
            ? undefined
            : { keys: clipboardKeys, onCopy, onPaste }
        }
      />
    </>
  )
}
