import {
  use,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useSyncExternalStore,
} from "react"
import type { LogPlace } from "@/adapter/in/components/log-scroll"
import type { LogSearch } from "@/adapter/in/components/log-view-options"
import type { KeyedLogLine } from "@/adapter/in/hooks/log-follow"
import {
  addedGroups,
  logNameOf,
  namesLabel,
  workloadRanges,
} from "@/adapter/in/hooks/log-view-parts"
import { OwnChangesContext } from "@/adapter/in/hooks/operations-context"
import type { LogHandover } from "@/adapter/in/hooks/useDetailLogs"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useLogEvents } from "@/adapter/in/hooks/useLogEvents"
import type { LogSaveRequest } from "@/adapter/in/hooks/useLogSave"
import { useLogWait } from "@/adapter/in/hooks/useLogWait"
import { useLogWorkloads } from "@/adapter/in/hooks/useLogWorkloads"
import { useOwnChanges } from "@/adapter/in/hooks/useOwnChanges"
import { zipLogLines } from "@/domain/log"
import type { EventWindow } from "@/domain/log-events"
import {
  followNote,
  type LogSource,
  logGroup,
  sourceKey,
} from "@/domain/log-sources"

// Maximum number of logs in the bottom panel (per cluster tab), because each keeps up to
// MAX_FOLLOWED requests open
export const MAX_DOCKED_LOGS = 3

// One log follower moved to the bottom panel
export interface DockedLog extends LogHandover {
  id: number
  // The search and the topmost visible line at the time of moving. null if following the end.
  search: LogSearch
  place: LogPlace | null
}

// Bottom panel log followers held by the cluster tab. Continue until stopped or the tab is
// unmounted.
export function useDockedLogs() {
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const list = useRef<readonly DockedLog[]>([])
  const nextId = useRef(1)
  useEffect(
    () => () => {
      for (const { follow } of list.current) follow.stop()
      list.current = []
    },
    [],
  )
  return {
    list: list.current,
    full: list.current.length >= MAX_DOCKED_LOGS,
    add: (log: Omit<DockedLog, "id">): number => {
      const id = nextId.current++
      list.current = [...list.current, { ...log, id }]
      redraw()
      return id
    },
    setWait: (id: number, waitId: number | null) => {
      list.current = list.current.map((log) =>
        log.id === id ? { ...log, waitId } : log,
      )
      redraw()
    },
    close: (id: number) => {
      list.current.find((log) => log.id === id)?.follow.stop()
      list.current = list.current.filter((log) => log.id !== id)
      redraw()
    },
  }
}

export type DockedLogs = ReturnType<typeof useDockedLogs>

// Values of one bottom panel log. The log argument owns the log following; here, only while shown
// (visible), read owned Pods and what is interleaved.
export function useDockedLog(
  context: Pick<
    DetailContext,
    "api" | "connectionId" | "reconnects" | "refusals" | "brief" | "kinds"
  >,
  log: DockedLog,
  {
    visible,
    showEvents,
    showOwnChanges,
    onWaitChange,
  }: {
    visible: boolean
    showEvents: boolean
    showOwnChanges: boolean
    onWaitChange: (waitId: number | null) => void
  },
) {
  const { reconnects, brief } = context
  const { follow, own, naming, ownKey, target } = log
  const state = useSyncExternalStore(follow.subscribe, follow.current)
  const wait = useLogWait(() => follow, target, {
    id: log.waitId,
    onChange: onWaitChange,
    disabled: null,
  })
  // While waiting for a word, read the owned Pods even if hidden, so replaced Pods can be followed
  const awaiting = wait.state?.status === "waiting"
  const workloads = useLogWorkloads(context, visible || awaiting, {
    added: own ? [own.workload, ...log.added] : log.added,
    found: own ? new Map([[ownKey, own.pods], ...log.found]) : log.found,
  })
  const { found, refresh } = workloads
  const groups = useMemo(() => {
    const taken = new Set<string>()
    const { labels } = naming
    const [first] = log.groups
    const pods = found.get(ownKey)
    if (!own)
      for (const source of first.candidates) taken.add(sourceKey(source))
    return [
      own
        ? logGroup({
            key: ownKey,
            label: first.label,
            pods: pods?.pods ?? [],
            containers: own.containers,
            previous: false,
            truncated: pods?.truncated ?? false,
            taken,
          })
        : first,
      ...addedGroups(log.added, found, labels, false, taken),
    ]
  }, [found, own, ownKey, naming, log.groups, log.added])
  const nameOf = useMemo(() => logNameOf(naming), [naming])
  useEffect(
    () =>
      follow.update({
        groups,
        selection: log.selection,
        previous: false,
        nameOf,
      }),
    [follow, groups, log.selection, nameOf],
  )
  useEffect(() => follow.setVisible(visible), [follow, visible])
  // Once all following ends or a container restarts, re-read the owned Pods and move to replaced
  // Pods
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read only once on end and on restart
  useEffect(() => {
    if (state.status === "ended" || state.restarts > 0) refresh()
  }, [state.status === "ended", state.restarts])
  // While hidden, status does not arrive, so re-read when the waiting side becomes unable to read
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read only once when it becomes unreadable
  useEffect(() => {
    if (!visible && wait.stalled) refresh()
  }, [visible, wait.stalled])
  // On reconnect, restart followers that ended in failure. useLogWorkloads re-reads the Pod list.
  const seen = useRef(reconnects)
  useEffect(() => {
    if (seen.current === reconnects) return
    seen.current = reconnects
    follow.retry()
  }, [follow, reconnects])

  // After discarding at the limit, from the oldest remaining line
  const windowOf = (source: LogSource): EventWindow => {
    const kept = state.kept.find(({ group }) => group === source.group)
    return { from: kept?.dropped ? kept.oldest : null, to: null }
  }
  const events = useLogEvents(context, {
    on: showEvents,
    active: visible,
    sources: state.seen,
    windowOf,
    from: state.lines.find(({ time }) => time !== null)?.time ?? null,
  })
  const changes = useOwnChanges(
    { ...context, target, object: log.object },
    {
      on: showOwnChanges,
      sources: state.seen,
      windowOf,
      group: ownKey,
      added: log.added,
    },
  )
  const lines = useMemo(
    () =>
      events.lines.length === 0 && changes.length === 0
        ? state.lines
        : zipLogLines<KeyedLogLine>([state.lines, events.lines, changes]),
    [state.lines, events.lines, changes],
  )
  const label = namesLabel(naming)
  const names = useMemo(
    () => (label === null ? null : { label, of: nameOf }),
    [label, nameOf],
  )
  const ownError = own ? (found.get(ownKey)?.error ?? "") : ""
  return {
    onShowOperation: use(OwnChangesContext).show,
    retry: () => {
      follow.retry()
      workloads.refresh()
    },
    view: {
      wait,
      lines,
      names,
      status: state.status,
      error: brief(state.error),
      reconnecting: state.reconnecting,
      waiting: state.waiting,
      dropped: state.dropped,
      followNote: followNote(groups, state.picked),
      workloads: workloadRanges(groups, {
        added: log.added,
        found,
        namespace: target.namespace,
        kept: state.kept,
        written: state.lines,
        brief,
      }),
      eventsError: events.error,
      eventsLimit: events.limit,
      eventsExpired: events.expired,
      session: log.selection,
    },
    // What to write to file. All candidates, as in the detail pane.
    saveRequest: {
      name: target.name,
      sources: groups.flatMap(({ candidates }) => candidates),
      previous: false,
      truncated: groups.some(({ truncated }) => truncated),
    } satisfies LogSaveRequest,
    // Why the owned Pod list could not be read
    podsError: brief(ownError),
  }
}
