import {
  createContext,
  use,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react"
import { ForwardPlacesContext } from "@/adapter/in/hooks/useSavedForwards"
import { errorText } from "@/domain/error-text"
import type { McpServer, McpShared } from "@/domain/mcp"
import type { ClusterApi } from "@/port/cluster-api"

export interface RunningMcp extends McpServer {
  connectionId: string
  shared: McpShared
  // Start time (UNIX milliseconds). Used to pick from the Operation Log what this server read.
  startedAt: number
}

// State per connection of the start and stop operations.
export interface McpAttempt {
  // Operation awaiting a response. null if none.
  doing: "start" | "stop" | null
  // Failure reason. Empty if none.
  error: string
}

export interface McpServers {
  // Those for which a started response arrived and a stopped response has not.
  servers: readonly RunningMcp[]
  attemptOf: (connectionId: string) => McpAttempt
  start: (connectionId: string, shared: McpShared) => void
  stop: (server: RunningMcp) => void
}

const IDLE: McpAttempt = { doing: null, error: "" }

// Distributes the result of useMcpServerList to the start screen, the status bar and the connection
// name menu.
export const McpServersContext = createContext<McpServers>({
  servers: [],
  attemptOf: () => IDLE,
  start: () => {},
  stop: () => {},
})

type Change = (servers: readonly RunningMcp[]) => readonly RunningMcp[]

// Holds the running MCP servers. Tokens are kept only in the UI's memory. Called only once, at the
// root of the UI. Besides the user stopping them, they stop only when the connection is closed, and
// the Rust side has stopped them then, so those without a connection are removed.
export function useMcpServerList(
  api: Pick<ClusterApi, "startMcpServer" | "stopMcpServer">,
): McpServers {
  const { places } = use(ForwardPlacesContext)
  const [started, setStarted] = useState<readonly RunningMcp[]>([])
  const [attempts, setAttempts] = useState<Record<string, McpAttempt>>({})
  // Even if clicked twice before re-rendering, only one is sent.
  const doing = useRef(new Set<string>())
  const open = JSON.stringify(
    places.flatMap(({ connectionIds }) => [...connectionIds]).sort(),
  )
  const servers = useMemo(() => {
    const ids = new Set<string>(JSON.parse(open))
    return started.filter(({ connectionId }) => ids.has(connectionId))
  }, [started, open])

  const attempt = useCallback(
    async (
      connectionId: string,
      kind: "start" | "stop",
      action: () => Promise<Change>,
    ) => {
      if (doing.current.has(connectionId)) return
      doing.current.add(connectionId)
      const settle = (state: McpAttempt) =>
        setAttempts((current) => ({ ...current, [connectionId]: state }))
      settle({ doing: kind, error: "" })
      try {
        const change = await action()
        setStarted(change)
        settle(IDLE)
      } catch (cause) {
        settle({ doing: null, error: errorText(cause) })
      } finally {
        doing.current.delete(connectionId)
      }
    },
    [],
  )

  return useMemo(
    () => ({
      servers,
      attemptOf: (connectionId) => attempts[connectionId] ?? IDLE,
      start: (connectionId, shared) =>
        void attempt(connectionId, "start", async () => {
          const startedAt = Date.now()
          const server = await api.startMcpServer(connectionId, shared)
          return (current) => [
            ...current,
            { ...server, connectionId, shared, startedAt },
          ]
        }),
      stop: (server) =>
        void attempt(server.connectionId, "stop", async () => {
          await api.stopMcpServer(server.id)
          return (current) => current.filter(({ id }) => id !== server.id)
        }),
    }),
    [api, servers, attempts, attempt],
  )
}
