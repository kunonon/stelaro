import { useEffect, useMemo, useRef, useState } from "react"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { isSecretKind } from "@/domain/manifest"
import {
  type Period,
  RECENT_FIELDS,
  type RecentWrite,
  recentKinds,
  recentWrites,
  writesOf,
} from "@/domain/recent-writes"
import {
  isSameKind,
  kindKey,
  NAMESPACE_KIND,
  type ResourceKind,
} from "@/domain/resource"

// Result of reading one kind.
interface KindRead {
  label: string
  writes: RecentWrite[]
  untimed: number
  capped: boolean
  // Reason it could not be read. Empty if read.
  error: string
  readAt: number | null
}

// Results so far of one read.
interface KindsRead {
  slot: string
  key: string
  total: number
  parts: KindRead[]
}

// Reads kinds in order, adding each as it finishes. Does not read while key is empty. While not
// active, does not read kinds not yet started, and reads the rest on return. When the kinds to read
// grow, reads only the added ones. On a re-read of the same slot, returns the previous results
// (shown) until it finishes.
function useKindsRead(
  api: DetailContext["api"],
  connectionId: string,
  namespace: string,
  kinds: readonly ResourceKind[],
  { slot, key, active }: { slot: string; key: string; active: boolean },
): { now: KindsRead | null; shown: KindsRead | null } {
  const [now, setNow] = useState<KindsRead | null>(null)
  // Results that were read to the end.
  const [last, setLast] = useState<KindsRead | null>(null)
  const latest = useRef(kinds)
  latest.current = kinds
  const run = useRef<{
    key: string
    started: Set<string>
    parts: KindRead[]
  } | null>(null)
  const count = kinds.length
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list of kinds is recreated on every render, so it is checked only when the count changes
  useEffect(() => {
    if (!key) {
      run.current = null
      setNow(null)
      setLast(null)
      return
    }
    if (!active) return
    const fresh = run.current?.key !== key
    if (fresh) run.current = { key, started: new Set(), parts: [] }
    const mine = run.current
    if (!mine) return
    const targets = latest.current.filter(
      (kind) => !mine.started.has(kindKey(kind)),
    )
    if (!fresh && targets.length === 0) return
    const total = mine.started.size + targets.length
    const publish = () => {
      if (run.current !== mine) return
      const next = { slot, key, total, parts: [...mine.parts] }
      setNow((before) => ({
        ...next,
        // Even if a kind started in the previous round arrives later, the added count stays
        // counted.
        total: before?.key === key ? Math.max(before.total, total) : total,
      }))
    }
    publish()
    let stopped = false
    settleLimited(
      targets.map((kind) => async () => {
        mine.started.add(kindKey(kind))
        const outcome = await sendAlways("", () =>
          api.readObjects(connectionId, kind, {
            namespace,
            fields: RECENT_FIELDS,
          }),
        )
        mine.parts.push(
          outcome.kind === "refused"
            ? {
                label: kind.label,
                writes: [],
                untimed: 0,
                capped: false,
                error: outcome.error,
                readAt: null,
              }
            : {
                label: kind.label,
                ...writesOf(kind, outcome.table),
                capped: outcome.table.truncated,
                error: "",
                readAt: outcome.readAt,
              },
        )
        publish()
      }),
      () => stopped,
    )
    return () => {
      stopped = true
    }
  }, [api, connectionId, namespace, slot, key, active, count])
  const current = now?.key === key ? now : null
  const complete = current !== null && current.parts.length === current.total
  if (complete && last !== current) setLast(current)
  return {
    now: current,
    shown: complete || last?.slot !== slot ? current : last,
  }
}

const NONE = { slot: "", key: "", secrets: false }

// "Recent writes" of a Namespace. Reads all kinds in the namespace when the tab is opened and on
// Refresh. Does not read on Refresh and Reconnect while not shown, and reads when next shown.
// Secrets are read only when "Include Secrets" is clicked, and on a Refresh clicked while still
// shown after that.
export function useRecentWrites({
  api,
  connectionId,
  target,
  kinds,
  kindList,
  tab,
  visible,
  lost,
  reconnects,
  brief,
}: DetailContext) {
  const offered = isSameKind(target.kind, NAMESPACE_KIND)
  const namespace = target.name
  const ready =
    offered && tab === "writes" && visible && !lost && !kindList.unread
  const slot = `${connectionId}/${namespace}`
  const [asks, setAsks] = useState(0)
  const keyOf = (count: number) => `${slot}/${reconnects}/${count}`
  // The round decided to read, and whether that round includes Secrets. Advances only while the tab
  // is shown.
  const [asked, setAsked] = useState(NONE)
  const [period, setPeriod] = useState<Period>("day")
  if (ready && asked.key !== keyOf(asks))
    setAsked({ slot, key: keyOf(asks), secrets: false })
  else if (asked.slot && (!offered || asked.slot !== slot)) setAsked(NONE)
  const mine = offered && asked.slot === slot ? asked : NONE
  const secretKinds = kinds.filter(isSecretKind)
  const { now, shown } = useKindsRead(
    api,
    connectionId,
    namespace,
    mine.secrets ? [...recentKinds(kinds), ...secretKinds] : recentKinds(kinds),
    { slot, key: mine.key, active: ready },
  )
  const parts = shown?.parts
  // Filtered and re-sorted only when what was read or the period changes.
  const found = useMemo(
    () =>
      recentWrites(
        (parts ?? []).flatMap(({ writes }) => writes),
        period,
        Date.now(),
      ),
    [parts, period],
  )
  if (!offered) return null
  const done = now?.parts.length ?? 0
  const total = now?.total ?? 0
  // Kinds unreadable for the same reason are combined into one.
  const failures = new Map<string, string[]>()
  const capped: string[] = []
  const times: number[] = []
  let untimed = 0
  for (const part of parts ?? []) {
    if (part.readAt !== null) times.push(part.readAt)
    if (part.capped) capped.push(part.label)
    untimed += part.untimed
    if (!part.error) continue
    const reason = brief(part.error)
    failures.set(reason, [...(failures.get(reason) ?? []), part.label])
  }
  const kindsError = kindList.unread ? brief(kindList.error) : ""
  const opened = tab === "writes" && visible && !lost
  return {
    namespace,
    period,
    setPeriod,
    rows: found.rows,
    // Count within the period. rows are the newest of them.
    found: found.total,
    untimed,
    failures: [...failures].map(([reason, labels]) => ({ reason, labels })),
    capped,
    done,
    total,
    // Includes waiting for the list of kinds. total is 0 during that time.
    reading: opened && !kindsError && (!now || done < total),
    // Whether all requested kinds have finished reading (including unreadable ones).
    complete: total > 0 && done === total,
    // Oldest time among the shown results. null if nothing has been read.
    readAt: times.length > 0 ? Math.min(...times) : null,
    // The reason, if the list of kinds has not been read.
    kindsError,
    failedGroups: kindList.failed.map(({ groupVersion }) => groupVersion),
    // The button is shown only while Secrets have not been read yet.
    includeSecrets:
      secretKinds.length > 0 && mine.key && !mine.secrets
        ? () => setAsked({ ...mine, secrets: true })
        : null,
    refresh: () => {
      setAsks(asks + 1)
      if (ready) setAsked({ ...mine, key: keyOf(asks + 1) })
    },
  }
}

export type RecentWritesValue = NonNullable<ReturnType<typeof useRecentWrites>>
