import { useSyncExternalStore } from "react"
import type { WaitConnection, WaitStore } from "@/adapter/in/hooks/wait-store"
import type { ClusterMapData } from "@/domain/cluster-map"
import { errorMessage } from "@/domain/error-text"
import {
  type FailureMemory,
  failuresFound,
  NO_FAILURE_MEMORY,
  newFailures,
  watchGaps,
} from "@/domain/failure-watch"
import type { ClusterApi } from "@/port/cluster-api"

export const WATCH = "Watch This Cluster"

// The watch of one connection. Exists only while turned on.
export interface ClusterWatch {
  // If null, the whole cluster.
  namespace: string | null
  // The time of the last successful read (milliseconds). null if not read yet.
  lastRead: number | null
  // The number of consecutive failed reads and the last reason. Returns to 0 on success.
  failures: number
  error: string
  // The sentence for kinds that are not watched. Empty if none.
  gaps: string
  // The reason it stopped. null while running. signIn means it stopped because authentication
  // expired.
  stopped: { error: string; signIn: boolean } | null
}

interface Held {
  connection: WaitConnection
  watch: ClusterWatch
  memory: FailureMemory
  // The mark of the current read. What arrives after it is replaced is discarded.
  run: object
  stop: (() => void) | null
}

// Watches per connection. They continue in hidden tabs, so they are kept outside React. New
// failures are queued in waits, which also issues the notification.
// The map that was read is passed to observe (to decide whether to remove known marks).
export function createWatchStore(
  api: Pick<ClusterApi, "watchCluster">,
  waits: Pick<WaitStore, "post">,
  {
    knownOf,
    observe,
  }: {
    knownOf: (connectionId: string) => ReadonlySet<string>
    observe: (connectionId: string, data: ClusterMapData) => void
  },
) {
  let watches: ReadonlyMap<string, ClusterWatch> = new Map()
  const all = new Map<string, Held>()
  const listeners = new Set<() => void>()
  const changed = () => {
    watches = new Map([...all].map(([id, { watch }]) => [id, watch]))
    for (const listener of listeners) listener()
  }
  const halt = (held: Held, stopped: NonNullable<ClusterWatch["stopped"]>) => {
    held.run = {}
    held.stop = null
    held.watch = { ...held.watch, stopped }
    changed()
    const title = `Stopped watching ${held.connection.name}`
    // The API server's reason text is shown only inside the app.
    const reason = stopped.signIn
      ? "Sign-in is required. Reconnect to continue"
      : "It could not be read"
    waits.post(
      {
        connection: held.connection,
        subject: held.connection.name,
        what: WATCH,
      },
      {
        tone: "failed",
        text: `${title}. ${reason}${stopped.error ? `: ${stopped.error}` : ""}`,
        notice: { title, body: reason },
      },
      1,
    )
  }
  const read = (held: Held, map: ClusterMapData) => {
    const now = Date.now()
    held.watch = {
      ...held.watch,
      lastRead: now,
      failures: 0,
      error: "",
      gaps: watchGaps(map),
    }
    const { connection } = held
    const { memory, fresh } = newFailures(
      held.memory,
      map,
      knownOf(connection.id),
      now,
    )
    held.memory = memory
    changed()
    observe(connection.id, map)
    if (fresh.length === 0) return
    const { text, notice } = failuresFound(fresh, connection.name)
    waits.post(
      { connection, subject: notice.title, what: WATCH },
      { tone: "failed", text, notice },
      fresh.length,
    )
  }
  const run = (held: Held) => {
    const mine = {}
    held.run = mine
    held.watch = { ...held.watch, failures: 0, error: "", stopped: null }
    changed()
    api
      .watchCluster(held.connection.id, held.watch.namespace, (event) => {
        if (held.run !== mine) return
        if (event.kind === "read") read(held, event.map)
        else if (event.kind === "stopped") halt(held, event)
        else {
          held.watch = {
            ...held.watch,
            failures: held.watch.failures + 1,
            error: event.error,
          }
          changed()
        }
      })
      .then(
        (stop) => {
          // Quit before starting, or already stopped.
          if (held.run === mine) held.stop = stop
          else stop()
        },
        (cause) => {
          if (held.run === mine)
            halt(held, { error: errorMessage(cause), signIn: false })
        },
      )
  }
  const stop = (connectionId: string) => {
    const held = all.get(connectionId)
    if (!held) return
    all.delete(connectionId)
    held.run = {}
    held.stop?.()
    changed()
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    watches: () => watches,
    // Starts watching. What is already failing on the first read is not announced, because it
    // existed before.
    start: (connection: WaitConnection, namespace: string | null) => {
      stop(connection.id)
      const held: Held = {
        connection,
        watch: {
          namespace,
          lastRead: null,
          failures: 0,
          error: "",
          gaps: "",
          stopped: null,
        },
        memory: NO_FAILURE_MEMORY,
        run: {},
        stop: null,
      }
      all.set(connection.id, held)
      run(held)
    },
    stop,
    // Starts a stopped watch again, keeping what it remembers. Failures that increased while
    // stopped are also announced.
    resume: (connectionId: string) => {
      const held = all.get(connectionId)
      if (held?.watch.stopped) run(held)
    },
  }
}

export type WatchStore = ReturnType<typeof createWatchStore>

export const useWatches = (store: WatchStore) =>
  useSyncExternalStore(store.subscribe, store.watches)

// The number of consecutive failed reads before reporting on the tab heading. A single failure is
// not made a fuss of.
const TELL_AFTER = 3

// The sentence added to the tab heading's description. undefined if there is nothing to tell.
export function watchWarning(watch: ClusterWatch | undefined) {
  if (watch?.stopped) return "watching stopped"
  if (watch && watch.failures >= TELL_AFTER)
    return "watching, but it cannot be read"
  return undefined
}
