import { useEffect, useRef, useState } from "react"
import { checkNamespaces } from "@/adapter/in/hooks/check-namespaces"
import {
  kindInTab,
  type TabKinds,
  type TabKindsOf,
} from "@/adapter/in/hooks/place"
import {
  combineScoped,
  readScoped,
  type ScopedTable,
  settleLimited,
} from "@/adapter/in/hooks/read-scoped"
import {
  type ConnectedCluster,
  useConnectedTabs,
} from "@/adapter/in/hooks/useConnectedTabs"
import { useListFields } from "@/adapter/in/hooks/useListFields"
import {
  type ClusterPlan,
  clusterMatches,
  clusterPlan,
  requestCount,
} from "@/domain/cluster-search"
import {
  groupedKind,
  noNamespaceText,
  problemOfCause,
  signInText,
  uncheckedNamespaceText,
} from "@/domain/elsewhere"
import {
  ALL_NAMESPACES,
  type CappedKind,
  type NamespaceScope,
  type SearchFailure,
} from "@/domain/namespace-scope"
import { plural } from "@/domain/plural"
import { isForbidden } from "@/domain/refused"
import type { ResourceKind, SearchGroup } from "@/domain/resource"
import {
  apiSelectors,
  closeOpen,
  type Query,
  withoutNamespaces,
} from "@/domain/search-query"
import type { ClusterApi } from "@/port/cluster-api"

type Api = Pick<ClusterApi, "listResources" | "readObject">

// A tab that is not connected. Restored from the last launch but not connected.
export interface UnconnectedTab {
  id: string
  name: string
}

// Result of one cluster
export interface ClusterResult {
  // Tab ID
  id: string
  name: string
  // blocked means it could not be searched (why is in reason). stopped means it was canceled
  // midway.
  state: "reading" | "done" | "stopped" | "blocked"
  reason: string
  // Number of kinds to read and number read
  total: number
  done: number
  query: Query | null
  groups: SearchGroup[]
  // The searched namespaces
  scope: NamespaceScope
  // Kinds searched only up to the count limit
  truncated: CappedKind[]
  failed: SearchFailure[]
  // That not all kinds of the cluster could be searched. null for a search with a fixed kind.
  kindsNote: string | null
  // Namespaces that did not exist or could not be verified
  namespaceNotes: string[]
}

export interface ClusterSearch {
  text: string
  // null if not started yet
  results: ClusterResult[] | null
  // The lower bound of requests to send and the number of clusters, shown before starting
  estimate: { requests: number; clusters: number }
  reading: boolean
  readAt: number | null
  // Removes only the namespace restriction and searches again. null if there is none or no
  // condition would remain without it.
  widen: (() => void) | null
  start: () => void
  stop: () => void
}

// The text when no kind could be read. If there is one reason, write only the reason without
// listing kind names.
function nothingRead(
  cluster: string,
  failed: SearchFailure[],
): Pick<ClusterResult, "reason" | "failed"> {
  const reasons = new Set(failed.map(({ reason }) => reason))
  const kinds = new Set(failed.map(({ kind }) => kind))
  if (reasons.size === 1)
    return {
      reason: `Could not search ${cluster}: ${failed[0].reason}`,
      failed: [],
    }
  return {
    reason: failed.every(({ refused }) => refused)
      ? `Could not search ${cluster}: not allowed to list any of the ${plural(kinds.size, "kind")}`
      : `Could not search any of the ${plural(kinds.size, "kind")} in ${cluster}`,
    failed,
  }
}

interface Run {
  stopped: boolean
  // Functions that output the results so far of unfinished clusters
  settle: Map<string, () => void>
}

// Runs the current search once on all connected tabs. Without a fixed kind, sends nothing until
// start is called.
// Does not re-read automatically. The limit on concurrent sends is held per cluster, so a slow
// cluster does not keep others waiting.
export function useClusterSearch(
  api: Api,
  {
    text: initialText,
    kind,
    kindsOf,
    unconnected,
  }: {
    // The search text and the kind it decides (see clusterPlan)
    text: string
    kind: ResourceKind | string | null
    kindsOf: TabKindsOf
    unconnected: readonly UnconnectedTab[]
  },
): ClusterSearch {
  const tabs = useConnectedTabs()
  const { fieldsOf, annotationsOf } = useListFields()
  const [text, setText] = useState(initialText)
  const [results, setResults] = useState<ClusterResult[] | null>(null)
  const [readAt, setReadAt] = useState<number | null>(null)
  const run = useRef<Run | null>(null)

  const stop = () => {
    const current = run.current
    run.current = null
    if (!current) return
    current.stopped = true
    for (const settle of current.settle.values()) settle()
  }

  const start = (text: string) => {
    stop()
    const current: Run = { stopped: false, settle: new Map() }
    run.current = current
    setText(text)
    setReadAt(null)
    const planned = tabs.map((tab) => ({ tab, ...planOf(tab, text) }))
    setResults([
      ...planned.map(({ tab, plan, reason, kindsNote }) => ({
        ...emptyResult(tab, plan ? "reading" : "blocked", reason),
        total: plan?.kinds.length ?? 0,
        kindsNote,
      })),
      ...unconnected.map((tab) =>
        emptyResult(tab, "blocked", "Not connected. Connect this tab first."),
      ),
    ])
    const update = (id: string, change: Partial<ClusterResult>) =>
      setResults(
        (all) =>
          all?.map((entry) =>
            entry.id === id ? { ...entry, ...change } : entry,
          ) ?? null,
      )
    const readings = planned.flatMap(({ tab, plan }) =>
      plan
        ? [readCluster(current, tab, plan, (change) => update(tab.id, change))]
        : [],
    )
    void Promise.all(readings).then(() => {
      if (run.current !== current) return
      run.current = null
      setReadAt(Date.now())
    })
  }

  const readCluster = async (
    current: Run,
    tab: ConnectedCluster,
    plan: ClusterPlan,
    update: (change: Partial<ClusterResult>) => void,
  ) => {
    const { connectionId } = tab
    const tables: SearchGroup[] = []
    const truncated: CappedKind[] = []
    const failed: SearchFailure[] = []
    const missing: string[] = []
    const unchecked: string[] = []
    let done = 0
    let ended = false
    const end = (change: Partial<ClusterResult>) => {
      if (ended) return
      ended = true
      current.settle.delete(tab.id)
      update(change)
    }
    const settle = (state: "done" | "stopped") => {
      // Output in kind list order, not in the order reading finished
      const at = ({ kind }: SearchGroup) => plan.kinds.indexOf(kind)
      const { query, groups } = clusterMatches(
        plan,
        tables.sort((a, b) => at(a) - at(b)),
        annotationsOf,
      )
      end({
        state,
        done,
        query,
        groups,
        scope: plan.scope,
        truncated,
        failed,
        // If something was found, the namespaces that could not be verified do exist
        namespaceNotes: [...missing, ...(groups.length > 0 ? [] : unchecked)],
      })
    }
    current.settle.set(tab.id, () => settle("stopped"))
    const halted = () => ended || current.stopped

    const check = await checkNamespaces(api, connectionId, plan.scope)
    if (halted()) return
    if (check.unchecked.some(({ code }) => code === 401))
      return end({ state: "blocked", reason: signInText(tab.name) })
    const scope = plan.scope.filter((name) => !check.missing.includes(name))
    if (plan.scope.length > 0 && scope.length === 0)
      return end({
        state: "blocked",
        reason: noNamespaceText(check.missing, tab.name),
      })
    if (check.missing.length > 0)
      missing.push(noNamespaceText(check.missing, tab.name))
    for (const { name, reason } of check.unchecked)
      unchecked.push(uncheckedNamespaceText(name, tab.name, reason))

    await settleLimited(
      plan.kinds.map((kind) => async () => {
        try {
          const read = await readKind(
            connectionId,
            kind,
            { ...plan, scope },
            halted,
          )
          if (halted()) return
          tables.push({ kind, table: read.table })
          truncated.push(
            ...(read.cappedIn.length > 0
              ? read.cappedIn.map((namespace) => ({
                  kind: kind.label,
                  namespace,
                }))
              : read.table.truncated
                ? [{ kind: kind.label }]
                : []),
          )
          failed.push(
            ...read.gaps.map((gap) => ({
              ...gap,
              kind: kind.label,
              refused: false,
            })),
          )
        } catch (cause) {
          if (halted()) return
          // If the credentials are rejected, the rest will not pass either
          if (problemOfCause(cause).kind === "sign-in")
            return end({ state: "blocked", reason: signInText(tab.name) })
          failed.push({
            kind: kind.label,
            reason: String(cause),
            refused: isForbidden(cause),
          })
        }
        done += 1
        update({ done })
      }),
      halted,
    )
    // If nothing could be read, do not treat it as searched (do not write "No matches")
    if (tables.length === 0 && failed.length > 0)
      return end({ state: "blocked", ...nothingRead(tab.name, failed) })
    settle("done")
  }

  const readKind = async (
    connectionId: string,
    kind: ResourceKind,
    { text, scope, single }: ClusterPlan,
    halted: () => boolean,
  ): Promise<ScopedTable> => {
    // Treat the current search as fully written and have the API server filter too
    const selectors = apiSelectors(`${closeOpen(text)} `, kind)
    const list = (namespace?: string) =>
      api.listResources(
        connectionId,
        kind,
        selectors?.fieldSelector,
        selectors?.labelSelector,
        namespace,
        fieldsOf(kind),
      )
    if (single || scope.length < 2)
      return readScoped(scope, list, new Map(), halted)
    // An all-kinds search reads with the all-namespaces URL so as not to increase requests, reading
    // only rejected kinds per namespace.
    // Reads one at a time so that concurrent sends do not multiply.
    try {
      return { table: await list(), gaps: [], cappedIn: [] }
    } catch (cause) {
      if (!isForbidden(cause) || halted()) throw cause
      const read = await settleLimited(
        scope.map((name) => () => list(name)),
        halted,
        1,
      )
      return combineScoped(
        scope,
        new Map(read.map((result, at) => [scope[at], result])),
        new Map(),
      )
    }
  }

  // What to read in that tab. If it cannot be read, plan is null with a reason.
  const planOf = (
    tab: ConnectedCluster,
    text: string,
  ): { plan: ClusterPlan | null; reason: string; kindsNote: string | null } => {
    const blocked = (reason: string) => ({
      plan: null,
      reason,
      kindsNote: null,
    })
    if (tab.signIn) return blocked(signInText(tab.name))
    const tabKinds = kindsOf(tab.connectionId)
    if (!tabKinds) return blocked(`${tab.name} is still opening. Search again.`)
    const plan = clusterPlan(text, kind, tabKinds.kinds)
    if (!plan) return blocked(noKindText(tab.name, tabKinds, kind))
    return {
      plan,
      reason: "",
      kindsNote: kind === null ? tabKinds.note : null,
    }
  }

  const latest = useRef({ start, stop })
  useEffect(() => {
    latest.current = { start, stop }
  })
  // A search fixed to one kind starts as soon as it is opened. On close, the remaining requests are
  // not sent.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only once on open
  useEffect(() => {
    if (kind !== null) latest.current.start(initialText)
    return () => latest.current.stop()
  }, [])

  const plans =
    results === null ? tabs.flatMap((tab) => planOf(tab, text).plan ?? []) : []
  const wider = withoutNamespaces(text)
  return {
    text,
    // Results of tabs closed midway are not shown, since they cannot be opened
    results:
      results?.map((entry) =>
        [...tabs, ...unconnected].some(({ id }) => id === entry.id)
          ? entry
          : emptyResult(entry, "blocked", CLOSED),
      ) ?? null,
    estimate: {
      requests: plans.reduce((sum, plan) => sum + requestCount(plan), 0),
      clusters: plans.length,
    },
    reading: results?.some(({ state }) => state === "reading") ?? false,
    readAt,
    // If nothing remains, it would be a search reading all of all kinds, so do not offer it
    widen: wider === text || wider.trim() === "" ? null : () => start(wider),
    start: () => start(text),
    stop,
  }
}

const CLOSED = "This tab was closed."

const emptyResult = (
  { id, name }: UnconnectedTab,
  state: ClusterResult["state"],
  reason: string,
): ClusterResult => ({
  id,
  name,
  state,
  reason,
  total: 0,
  done: 0,
  query: null,
  groups: [],
  scope: ALL_NAMESPACES,
  truncated: [],
  failed: [],
  kindsNote: null,
  namespaceNotes: [],
})

// Why that kind cannot be searched. If the kind list is unread, do not say it does not exist.
function noKindText(
  cluster: string,
  tab: TabKinds,
  kind: ResourceKind | string | null,
): string {
  if (kind === null) return ""
  const { unread, error } = tab.kindList
  if (unread && !error)
    return `Still checking ${cluster} for kinds. Search again in a moment.`
  if (typeof kind === "string")
    return tab.note === null
      ? `${cluster} has no kind named "${kind}".`
      : `Could not check ${cluster} for the kind "${kind}". ${tab.note}`
  const found = kindInTab(tab, kind)
  return found.state === "unknown"
    ? `Could not check ${cluster} for the kind ${kind.kind}: ${found.reason}`
    : `${cluster} does not serve ${groupedKind(kind)}.`
}
