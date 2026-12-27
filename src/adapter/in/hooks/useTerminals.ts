import { useEffect, useReducer, useRef } from "react"
import {
  createTerminalWait,
  type TerminalWait,
} from "@/adapter/in/hooks/terminal-wait"
import { useWaitPlace } from "@/adapter/in/hooks/wait-store"
import {
  createTerminalScreen,
  type TerminalScreen,
} from "@/adapter/in/ui/terminal-screen"
import { errorMessage } from "@/domain/error-text"
import type { ResourceRef } from "@/domain/resource"
import type { TerminalEnd } from "@/domain/temporary-pod"
import { terminalWaitResult } from "@/domain/waiting"
import type {
  ClusterApi,
  TerminalMode,
  TerminalSession,
  TerminalTarget,
} from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"

// idle: not opened yet. connecting: connecting. open: connected. ended: finished (closed or
// failed).
export type TerminalStatus = "idle" | "connecting" | "open" | "ended"

interface TerminalState {
  status: TerminalStatus
  mode: TerminalMode | null
  // The connected (or connecting) Pod. Connecting to a copy made by Debug, or to a Pod for
  // inspecting a Node, differs from the open resource.
  namespace: string
  pod: string
  // The selected container. In Debug, the one to share the process namespace with.
  container: string
  // The connected (or connecting) container. In Debug, the container that was added.
  connectedContainer: string
  // Whether input reaches it. false when attaching to a container that did not open stdin.
  input: boolean
  // Whether closing also closes the container's stdin (Attach to a stdinOnce container).
  stdinOnce: boolean
  // Progress until connected.
  message: string
  // The reason it failed, or ended with a non-zero code.
  error: string
  // The reason copying, pasting or opening a link failed. Appended to the terminal status line.
  // Cleared on the next attempt or on reopening.
  notice: string
}

const IDLE: TerminalState = {
  status: "idle",
  mode: null,
  namespace: "",
  pod: "",
  container: "",
  connectedContainer: "",
  input: false,
  stdinOnce: false,
  message: "",
  error: "",
  notice: "",
}

interface Terminal {
  state: TerminalState
  screen: TerminalScreen
  session: TerminalSession | null
  // Incremented on each open, to discard late notices from the old terminal and a terminal that
  // finished opening after being closed.
  generation: number
  // The size changed before opening finished. Sent only once after opening (when opened before
  // being shown, it changes when shown).
  pendingSize: { cols: number; rows: number } | null
  // Called only once when the current terminal ends.
  onEnd: ((by: TerminalEnd) => void) | null
  // Waiting for a bell, silence or exit. The id is the one in the waiting list.
  wait: (TerminalWait & { id: number }) | null
}

// A terminal moved to the bottom area.
interface Docked {
  id: number
  // The resource of the detail pane that opened the terminal (Pod or Node).
  origin: ResourceRef
  terminal: Terminal
}

export const isLive = ({ status }: Pick<TerminalState, "status">) =>
  status === "connecting" || status === "open"

// Terminals inside containers, held by the cluster tab: one per detail pane, plus those moved to
// the bottom area. Output is written directly to the screen (TerminalScreen) and is not held in
// state.
// A terminal may be opened before its pane. Typed characters and size are also sent without going
// through the pane's component.
// Reopening closes the previous terminal. When shownPane (the key of the detail pane currently
// drawn) changes, the previous pane's terminal is closed as if the user closed it.
// A terminal moved to the bottom area continues until the user closes it or the tab unmounts.
// It is not closed by the pane's effect cleanup (StrictMode in development cleans up and runs
// again, which would close it right after connecting).
// Open only on a user action (opening from an effect makes StrictMode add two Debug containers).
export function useTerminals(
  api: Pick<ClusterApi, "openTerminal">,
  desktop: Pick<DesktopApi, "readClipboardText" | "writeClipboardText">,
  connectionId: string,
  shownPane: string | null,
) {
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const { waits, connection } = useWaitPlace()
  const all = useRef(new Map<string, Terminal>())
  const docked = useRef<readonly Docked[]>([])
  const nextId = useRef(1)

  const change = (terminal: Terminal, next: Partial<TerminalState>) => {
    terminal.state = { ...terminal.state, ...next }
    redraw()
  }
  // The user closed it, or stopped waiting. Do not announce.
  const dropWait = (terminal: Terminal) => {
    if (terminal.wait) waits.cancel(terminal.wait.id)
  }
  const startWait = (terminal: Terminal) => {
    const { pod, namespace, connectedContainer } = terminal.state
    const wait = createTerminalWait(terminal.screen.isViewed, (end) => {
      terminal.wait = null
      waits.end(
        id,
        terminalWaitResult(
          `Terminal in Pod ${pod}`,
          [namespace, connection.name].filter(Boolean).join(" · "),
          end,
        ),
      )
      redraw()
    })
    const id = waits.begin({
      connection,
      subject: `Terminal in Pod ${pod} (${connectedContainer}) in ${namespace}`,
      what: "Notify me",
      text: "Waiting for a bell, 30 seconds without output, or the end of the terminal",
      stop: () => {
        wait.stop()
        terminal.wait = null
        redraw()
      },
    })
    terminal.wait = { ...wait, id }
    redraw()
  }
  const stop = (terminal: Terminal) => {
    dropWait(terminal)
    terminal.generation += 1
    terminal.session?.close()
    terminal.session = null
    terminal.pendingSize = null
  }
  const ended = (terminal: Terminal, by: TerminalEnd) => {
    const { onEnd } = terminal
    terminal.onEnd = null
    onEnd?.(by)
  }

  const everyTerminal = () => [
    ...all.current.values(),
    ...docked.current.map(({ terminal }) => terminal),
  ]

  const of = (pane: string): Terminal => {
    const known = all.current.get(pane)
    if (known) return known
    const terminal: Terminal = {
      state: IDLE,
      screen: createTerminalScreen({
        // Input while connecting is discarded. Before connecting it is not echoed, and buffering it
        // would send it all to the shell at once upon connecting.
        onData: (data) => {
          if (terminal.state.status === "open") terminal.session?.send(data)
        },
        onResize: (cols, rows) => {
          if (terminal.session) terminal.session.resize(cols, rows)
          else terminal.pendingSize = { cols, rows }
        },
        onBell: () => terminal.wait?.bell(),
      }),
      session: null,
      generation: 0,
      pendingSize: null,
      onEnd: null,
      wait: null,
    }
    all.current.set(pane, terminal)
    return terminal
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: close only when the drawn pane changes
  useEffect(() => {
    for (const [pane, terminal] of all.current) {
      if (pane === shownPane) continue
      all.current.delete(pane)
      stop(terminal)
      terminal.screen.dispose()
      ended(terminal, "user")
      redraw()
    }
  }, [shownPane])
  // Close all when the tab unmounts. The connection is also cut, so onEnd is not called (Pods that
  // were created are cleaned up by Rust's registration).
  // biome-ignore lint/correctness/useExhaustiveDependencies: run only once on unmount
  useEffect(
    () => () => {
      for (const terminal of everyTerminal()) {
        stop(terminal)
        terminal.screen.dispose()
      }
      all.current.clear()
      docked.current = []
    },
    [],
  )

  const open = async (
    pane: string,
    target: Omit<TerminalTarget, "cols" | "rows">,
    onEnd: ((by: TerminalEnd) => void) | null = null,
  ) => {
    const terminal = of(pane)
    stop(terminal)
    ended(terminal, "user")
    terminal.onEnd = onEnd
    terminal.screen.reset()
    const mine = terminal.generation
    let over = false
    const end = (by: TerminalEnd, error: string) => {
      over = true
      if (terminal.wait?.closed(error) === false) dropWait(terminal)
      change(terminal, { status: "ended", message: "", error })
      ended(terminal, by)
    }
    change(terminal, {
      ...IDLE,
      status: "connecting",
      mode: target.mode,
      namespace: target.namespace,
      pod: target.pod,
      container: target.container,
      connectedContainer: target.container,
    })
    try {
      const opened = await api.openTerminal(
        connectionId,
        { ...target, ...terminal.screen.size() },
        (event) => {
          if (terminal.generation !== mine) return
          switch (event.kind) {
            case "output":
              terminal.screen.write(event.data)
              terminal.wait?.output()
              break
            case "status":
              change(terminal, { message: event.message })
              break
            case "connected":
              change(terminal, {
                status: "open",
                connectedContainer: event.container,
                input: event.input,
                stdinOnce: event.stdinOnce,
                message: "",
              })
              break
            case "end":
              // Clean up terminals left on the implementation side.
              terminal.session?.close()
              terminal.session = null
              end(event.exited ? "exited" : "failed", event.error ?? "")
              break
          }
        },
      )
      // Closed before opening finished, reopened, the pane changed, or it ended right after
      // opening.
      if (terminal.generation !== mine || over) {
        opened.close()
        return
      }
      terminal.session = opened
      if (terminal.pendingSize)
        opened.resize(terminal.pendingSize.cols, terminal.pendingSize.rows)
    } catch (cause) {
      if (terminal.generation === mine) end("failed", String(cause))
    }
  }

  // The shape passed to the screen. It is the same wherever it is shown.
  const viewOf = (terminal: Terminal) => {
    const setNotice = (notice: string) => change(terminal, { notice })
    return {
      ...terminal.state,
      screen: terminal.screen,
      setNotice,
      // If the bell rings, output stops, or it ends while unwatched, announce it only once.
      notifying: terminal.wait !== null,
      toggleNotify: () => {
        if (terminal.wait) dropWait(terminal)
        else if (terminal.state.status === "open") startWait(terminal)
      },
      // The user closed it.
      close: () => {
        stop(terminal)
        if (terminal.state.status !== "idle")
          change(terminal, { status: "ended", message: "", error: "" })
        ended(terminal, "user")
      },
      // Writes the text selected in the terminal to the OS clipboard.
      copy: async (text: string) => {
        setNotice("")
        try {
          await desktop.writeClipboardText(text)
        } catch (cause) {
          setNotice(`Could not copy to the clipboard: ${errorMessage(cause)}`)
        }
      },
      // Returns the text of the OS clipboard, or null if it cannot be read.
      paste: async (): Promise<string | null> => {
        setNotice("")
        try {
          return await desktop.readClipboardText()
        } catch (cause) {
          setNotice(`Could not read the clipboard: ${errorMessage(cause)}`)
          return null
        }
      },
    }
  }

  return {
    // Terminals that are connecting or connected, including those in the bottom area.
    live: everyTerminal()
      .map(({ state }) => state)
      .filter(isLive),
    // The terminal of that pane. idle if not opened yet.
    inPane: (pane: string) => viewOf(of(pane)),
    // Terminals in the bottom area, in the order they were moved.
    docked: docked.current.map(({ id, origin, terminal }) => ({
      id,
      origin,
      ...viewOf(terminal),
      // Removes an ended terminal from the bottom area.
      remove: () => {
        if (isLive(terminal.state)) return
        docked.current = docked.current.filter((entry) => entry.id !== id)
        terminal.screen.dispose()
        redraw()
      },
    })),
    // Moves the pane's terminal to the bottom area while still connected. The pane returns to the
    // not-yet-opened state.
    // The communication, output and cleanup on exit are held by the terminal, so they do not
    // change.
    toDock: (pane: string, origin: ResourceRef): number | null => {
      const terminal = all.current.get(pane)
      if (!terminal || !isLive(terminal.state)) return null
      all.current.delete(pane)
      const id = nextId.current++
      docked.current = [...docked.current, { id, origin, terminal }]
      redraw()
      return id
    },
    open,
  }
}

export type Terminals = ReturnType<typeof useTerminals>
export type DockedTerminal = Terminals["docked"][number]
