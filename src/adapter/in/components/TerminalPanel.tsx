import { type ReactNode, useEffect, useRef, useState } from "react"
import { ErrorDetails } from "@/adapter/in/components/ErrorDetails"
import { Loading } from "@/adapter/in/components/Loading"
import { TerminalNotifyButton } from "@/adapter/in/components/TerminalNotifyButton"
import { terminalStatusLine } from "@/adapter/in/components/terminal-text"
import type { TerminalStatus } from "@/adapter/in/hooks/useTerminals"
import { Button } from "@/adapter/in/ui/button"
import { Terminal } from "@/adapter/in/ui/terminal"
import type {
  TerminalClipboardKeys,
  TerminalScreen,
} from "@/adapter/in/ui/terminal-screen"
import type { ColorScheme } from "@/domain/settings"

// What the terminal's owner and App pass in
export interface TerminalPanelView {
  screen: TerminalScreen
  colorScheme: ColorScheme
  onClose: () => void
  // Moves it to the bottom panel while keeping it connected
  onDock: () => void
  // Key bindings for copy and paste. When null (macOS, and before the OS has been read), the
  // terminal does not handle them.
  clipboardKeys: TerminalClipboardKeys | null
  onCopy: (text: string) => void
  onPaste: () => Promise<string | null>
  // A link written in the output was clicked
  onLink: (url: string) => void
  // Why copying, pasting or opening a link failed. Empty if none.
  notice: string
  // Why it ended. When the original message is attached, it can be expanded and read.
  error: string
  // Whether it is waiting for a bell, silence or exit
  notifying: boolean
  onNotifyToggle: () => void
}

// The terminal and the rows above it (controls and Disconnect, warnings, status)
export function TerminalPanel({
  status,
  text,
  controls,
  notes,
  lines,
  idleFocusId,
  screen,
  colorScheme,
  onClose,
  onDock,
  clipboardKeys,
  onCopy,
  onPaste,
  onLink,
  notice,
  error,
  notifying,
  onNotifyToggle,
}: TerminalPanelView & {
  status: TerminalStatus
  // The status text
  text: string
  // What goes on the left of the top row
  controls: ReactNode
  notes?: ReactNode
  // Rows for Pods the app created, shown below the status row
  lines: ReactNode
  // ID of the element that receives focus leaving the terminal while not connected
  idleFocusId: string
}) {
  const busy = status === "connecting" || status === "open"
  // Whether it ended without connecting. If it was merely rejected, there is no terminal to leave,
  // so the key for moving out is not shown.
  const [refused, setRefused] = useState(false)
  if (status === "connecting" && !refused) setRefused(true)
  if (status === "open" && refused) setRefused(false)

  // Once connected, make it ready for typing immediately
  useEffect(() => {
    if (status === "open") screen.focus()
  }, [status, screen])
  const disconnectButton = useRef<HTMLButtonElement>(null)
  // The connect button and Disconnect swap when pressed. Only when the pressed button is removed
  // and focus is lost, move focus to the thing to use next.
  const linesRow = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (document.activeElement !== document.body) return
    if (status === "connecting") disconnectButton.current?.focus()
    if (status === "ended")
      (
        linesRow.current?.querySelector("button") ??
        document.getElementById(idleFocusId)
      )?.focus()
  }, [status, idleFocusId])
  // Ctrl+Shift+X moves out to the row above the terminal: to Disconnect while connected, otherwise
  // to the first field of the top row.
  const leaveTerminal = () => {
    if (busy && disconnectButton.current) disconnectButton.current.focus()
    else document.getElementById(idleFocusId)?.focus()
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
        {controls}
        {busy && (
          <div className="ml-auto flex items-center gap-2">
            {status === "open" && (
              <>
                <TerminalNotifyButton
                  size="sm"
                  notifying={notifying}
                  onToggle={onNotifyToggle}
                />
                <Button variant="outline" size="sm" onClick={onDock}>
                  Move to bottom panel
                </Button>
              </>
            )}
            <Button
              ref={disconnectButton}
              variant="ghost"
              size="sm"
              onClick={onClose}
            >
              Disconnect
            </Button>
          </div>
        )}
      </div>
      {notes}
      <p
        // While connecting, the loading indicator holds the role
        role={status === "connecting" ? undefined : "status"}
        className="border-b px-3 py-1 text-xs break-words text-muted-foreground"
      >
        {status === "connecting" ? (
          <Loading label={terminalStatusLine(status, text, notice, refused)} />
        ) : (
          terminalStatusLine(status, text, notice, refused)
        )}
      </p>
      <ErrorDetails error={error} className="border-b px-3 py-1" />
      <div ref={linesRow}>{lines}</div>
      <Terminal
        screen={screen}
        role="group"
        aria-label="Terminal"
        className="flex-1"
        colorScheme={colorScheme}
        onLeave={leaveTerminal}
        onLink={onLink}
        clipboard={
          clipboardKeys === null
            ? undefined
            : { keys: clipboardKeys, onCopy, onPaste }
        }
      />
    </div>
  )
}
