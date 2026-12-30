import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import { useListFields } from "@/adapter/in/hooks/useListFields"
import { useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import { errorMessage } from "@/domain/error-text"
import type { ListCursor, ResourceKind } from "@/domain/resource"
import type { ClusterApi, ListChange } from "@/port/cluster-api"

// A list whose continuation can be received. A new object is made every time the list is read.
export interface WatchStart {
  // Marker of kind and scope. Used to remember rejections.
  key: string
  kind: ResourceKind
  namespace: string | undefined
  cursor: ListCursor
  // Time the list finished being read.
  at: number
}

// While connected, "still connected" arrives every minute even without changes. If nothing arrives
// for longer than this, the connection is taken to be lost or the machine asleep, and the list is
// re-read.
const SILENT_MS = 3 * 60_000
const CHECK_MS = 10_000

const onVisibility = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify)
  return () => document.removeEventListener("visibilitychange", notify)
}

// Receives the continuation of a finished list (start) by watch, in place of re-reading on an
// interval. Receives only while the list is on screen (active and the window) and the refresh mode
// is auto. When any of these stops holding, closes it and schedules the next re-read from the time
// it closed. On return, always re-reads the list before resubscribing (changes made while closed do
// not arrive). Open watches are not closed when congestion makes it slowed. No new ones are
// started.
//
// When it ends by closing on time (closed) or being unable to continue (expired), re-reads the list
// right away. Also re-reads after 3 minutes with nothing arriving (connection lost, return from
// sleep). The time in between is not treated as fresh. When it ends less than 10 seconds after
// starting, or on a communication failure, waits before re-reading (so as not to repeat re-reads).
// A rejected kind and scope is not tried until the connection is reconnected (reloads advances),
// and falls back to re-reading on an interval.
export function useListWatch(
  api: Pick<ClusterApi, "watchResources">,
  connectionId: string,
  start: WatchStart | null,
  active: boolean,
  reloads: number,
  list: {
    apply: (change: ListChange & { kind: "changes" }, at: number) => void
    // No changes, but known to be fresh as of at.
    confirm: (at: number) => void
    refresh: () => void
    schedule: (from?: number) => () => void
  },
) {
  const mode = useRefreshMode()
  const { fieldsOf } = useListFields()
  const visible = useSyncExternalStore(onVisibility, () => !document.hidden)
  const watches = active && visible && (mode === "auto" || mode === "slowed")
  const [live, setLive] = useState(false)
  const [denied, setDenied] = useState({
    reloads,
    reasons: new Map<string, string>(),
  })
  const reasons = denied.reloads === reloads ? denied.reasons : null
  const latest = useRef({ mode, list, reasons, reloads })
  useEffect(() => {
    latest.current = { mode, list, reasons, reloads }
  })
  // A start whose continuation can no longer be received: one already started, or one that has aged
  // without being able to start.
  const used = useRef<WatchStart | null>(null)

  useEffect(() => {
    if (!start) return
    const now = latest.current
    const spent = used.current === start
    if (!watches) {
      used.current = start
      return now.list.schedule(spent ? Date.now() : start.at)
    }
    if (spent) {
      now.list.refresh()
      return
    }
    if (now.mode === "slowed" || now.reasons?.has(start.key))
      return now.list.schedule(start.at)

    used.current = start
    const startedAt = Date.now()
    // Time something last arrived.
    let heard = startedAt
    let ended = false
    let stop: (() => void) | undefined
    let cancel: (() => void) | undefined
    const finish = () => {
      ended = true
      clearInterval(timer)
      setLive(false)
    }
    // If nothing has arrived for a long time, ends, re-reads and returns true.
    const lost = () => {
      if (Date.now() - heard <= SILENT_MS) return false
      finish()
      stop?.()
      latest.current.list.refresh()
      return true
    }
    const timer = setInterval(lost, CHECK_MS)
    api
      .watchResources(
        connectionId,
        start.kind,
        {
          cursor: start.cursor,
          namespace: start.namespace,
          fields: fieldsOf(start.kind),
        },
        (change) => {
          if (ended || lost()) return
          const { list, reloads } = latest.current
          const at = Date.now()
          heard = at
          if (change.kind !== "end") {
            if (change.kind === "changes") list.apply(change, at)
            else list.confirm(at)
            return
          }
          finish()
          const { reason, error } = change
          if (reason === "refused") {
            setDenied((current) => ({
              reloads,
              reasons: new Map([
                ...(current.reloads === reloads ? current.reasons : []),
                [start.key, errorMessage(error ?? "")],
              ]),
            }))
            cancel = list.schedule(start.at)
            return
          }
          const wasLive = reason === "closed" || reason === "expired"
          if (wasLive) list.confirm(at)
          if (wasLive && at - startedAt >= AUTO_REFRESH_MS) list.refresh()
          else cancel = list.schedule()
        },
      )
      .then(
        (unwatch) => {
          if (ended) {
            unwatch()
            return
          }
          stop = unwatch
          setLive(true)
        },
        // Failure before sending (no connection and so on). The next re-read reports the reason.
        () => {
          if (ended) return
          finish()
          cancel = latest.current.list.schedule()
        },
      )
    return () => {
      finish()
      cancel?.()
      stop?.()
    }
  }, [api, connectionId, start, watches, fieldsOf])

  return {
    live,
    // Reason it was rejected for that kind and scope (WatchStart.key). null if not rejected.
    refusalOf: (key: string | null) =>
      (key === null ? null : reasons?.get(key)) ?? null,
  }
}
