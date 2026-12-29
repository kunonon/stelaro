import { useLayoutEffect, useRef, useState } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import type { McpAttempt, RunningMcp } from "@/adapter/in/hooks/useMcpServers"
import { Button } from "@/adapter/in/ui/button"
import { AttachIcon } from "@/adapter/in/ui/icons"
import { Popover } from "@/adapter/in/ui/popover"
import { sharedText } from "@/domain/mcp"
import { type Operation, requestText } from "@/domain/operation"
import { plural } from "@/domain/plural"

// Status bar mark for running MCP servers. Pressing it shows what is exposed, what was read last,
// and Stop.
export function McpServersButton({
  servers,
  contextOf,
  lastReadOf,
  attemptOf,
  onShowRead,
  onStop,
  onGone,
}: {
  servers: readonly RunningMcp[]
  contextOf: (connectionId: string) => string
  // Record of the last read through that server. null if none yet.
  lastReadOf: (server: RunningMcp) => Operation | null
  attemptOf: (connectionId: string) => McpAttempt
  // Shows that record in the Operation Log.
  onShowRead: (operation: Operation) => void
  onStop: (server: RunningMcp) => void
  // The item disappeared while it had focus. The caller decides where focus moves.
  onGone: () => void
}) {
  const [open, setOpen] = useState(false)
  // Whether focus is in the list or on the open button (the list is rendered in a Portal, but React
  // events arrive here).
  const focused = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const latestOnGone = useRef(onGone)
  latestOnGone.current = onGone
  const count = servers.length
  // Focus disappears with the Stop of the stopped row. Move to the open button if other rows
  // remain, otherwise where the caller decides.
  useLayoutEffect(() => {
    if (count === 0) setOpen(false)
    if (!focused.current || document.activeElement !== document.body) return
    if (count > 0) trigger.current?.focus()
    else {
      focused.current = false
      latestOnGone.current()
    }
  }, [count])
  if (count === 0) return null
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
        label="MCP servers"
        align="end"
        className="flex max-h-[70vh] w-96 max-w-[90vw] flex-col gap-3 overflow-y-auto"
        open={open}
        onOpenChange={setOpen}
        trigger={
          <Button ref={trigger} variant="ghost" size="xs">
            <AttachIcon />
            {plural(count, "MCP server")}
          </Button>
        }
      >
        <ul className="flex flex-col gap-3">
          {servers.map((server) => {
            const context = contextOf(server.connectionId)
            const last = lastReadOf(server)
            const { doing, error } = attemptOf(server.connectionId)
            return (
              <li key={server.id} className="flex items-start gap-3">
                <div className="min-w-0 flex-1 space-y-0.5 text-xs text-muted-foreground">
                  <p className="text-sm wrap-anywhere text-popover-foreground">
                    {context}
                  </p>
                  <p className="wrap-anywhere">{server.url}</p>
                  <p>{sharedText(server.shared)}</p>
                  {last ? (
                    <Button
                      variant="link"
                      size="xs"
                      className="h-auto justify-start p-0 text-left whitespace-normal wrap-anywhere"
                      onClick={() => {
                        setOpen(false)
                        onShowRead(last)
                      }}
                    >
                      {`Last read: ${last.request ? requestText(last.request) : last.target}`}
                    </Button>
                  ) : (
                    <p>Nothing read yet</p>
                  )}
                  {doing === "stop" && <Loading label="Stopping the server…" />}
                  {error && (
                    <p role="alert" className="wrap-anywhere text-destructive">
                      {`Could not stop the server: ${error}`}
                    </p>
                  )}
                </div>
                <Button
                  variant="outline"
                  size="xs"
                  aria-label={`Stop the MCP server for ${context}`}
                  disabled={doing !== null}
                  focusableWhenDisabled
                  onClick={() => onStop(server)}
                >
                  Stop
                </Button>
              </li>
            )
          })}
        </ul>
      </Popover>
    </span>
  )
}
