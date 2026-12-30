import { useEffect, useRef, useState } from "react"
import { readScoped, type ScopedTable } from "@/adapter/in/hooks/read-scoped"
import {
  AUTO_REFRESH_MS,
  SEARCH_REFRESH_MS,
  useAutoRefresh,
} from "@/adapter/in/hooks/useAutoRefresh"
import { useListFields } from "@/adapter/in/hooks/useListFields"
import { useListWatch, type WatchStart } from "@/adapter/in/hooks/useListWatch"
import { refreshWait, useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import { errorMessage } from "@/domain/error-text"
import { applyListChanges } from "@/domain/list-changes"
import {
  ALL_NAMESPACES,
  type NamespaceScope,
  sameScope,
  scopeKey,
  singleNamespace,
} from "@/domain/namespace-scope"
import { isForbidden } from "@/domain/refused"
import {
  DEFAULT_RESOURCE_KIND,
  kindKey,
  type ResourceKind,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"
import { listFieldsOf } from "@/domain/row-fields"
import type { ClusterApi } from "@/port/cluster-api"

interface ListState extends Pick<ScopedTable, "gaps" | "cappedIn"> {
  table: ResourceTable | null
  loading: boolean
  error: string
  // Whether the last failure was a refusal for lack of permission (403). Kept until the result
  // arrives, even during a re-read.
  refused: boolean
  // Which kind and scope table belongs to. kind and scope change to the new ones before reading
  // finishes.
  tableKey: string | null
  // Last contents before disappearing of rows found by watch to have disappeared after the whole
  // list was read.
  removed: ResourceRow[]
  // Time the whole list finished being read and time it was last known to be fresh (milliseconds).
  // null if not read yet. readAt also advances when a change or "still connected" arrives by watch.
  tableAt: number | null
  readAt: number | null
}

// Marker of the kind and the scope read.
const listKey = (kind: ResourceKind, target: NamespaceScope) =>
  `${kindKey(kind)}|${scopeKey(target)}`

const NOTHING = {
  table: null,
  tableKey: null,
  removed: [],
  gaps: [],
  cappedIn: [],
  tableAt: null,
  readAt: null,
}

// Interval at which something always arrives while a watch is connected. Staleness is counted from
// it.
const WATCH_CONFIRM_MS = 60_000

// When reading more namespaces than this at once, the interval is extended.
const MANY_NAMESPACES = 6

// Holds the selected resource kind and its list. Re-reads when a kind is selected or a refresh is
// requested. The caller passes true for active when the list is on screen and may be re-read in the
// background. While true, re-reads at a fixed interval even without being asked. The first load
// happens even when false. The namespace scope that narrows the list is also held here (the initial
// value is initialScope). With a scope, namespaced kinds are read with each namespace's URL
// (/namespaces/<ns>/...) and merged into one table (read-scoped.ts). Narrowing before the limit
// (LIST_LIMIT) cuts off means later namespaces are not missed even for kinds with many items. Users
// allowed to list only within those namespaces can also read. Kinds without namespaces (such as
// Node) are read with the cluster-wide URL. To change kind and scope together, pass both to
// selectKind, which reads only once.
//
// Those refused for lack of permission (403) are not requested by background re-reads, because
// requests that will be refused and failure rows in the Operation Log would pile up every 15 or 10
// seconds. They are requested again on any of refresh, a kind or scope change, a reconnect (reloads
// advances) or a change in this tab (changes advances).
//
// A list read to the end with a single URL receives its continuation by watch and is not re-read on
// an interval (useListWatch).
export function useResourceList(
  api: Pick<ClusterApi, "listResources" | "watchResources">,
  connectionId: string,
  active = true,
  initialScope: NamespaceScope = ALL_NAMESPACES,
  reloads = 0,
  changes = 0,
  // Kind shown first (the kind viewed at the previous launch).
  initialKind = DEFAULT_RESOURCE_KIND,
  // true while the kind to show is not decided yet. Waits without reading.
  held = false,
) {
  // Made a new object on every update so that a re-read runs even for the same kind. quiet is a
  // background re-read, showing no loading indicator. On failure, the current list is kept on every
  // path.
  const [query, setQuery] = useState({
    kind: initialKind,
    quiet: false,
  })
  const [scope, storeScope] = useState(initialScope)
  const [state, setState] = useState<ListState>({
    ...NOTHING,
    loading: true,
    error: "",
    refused: false,
  })
  // Scope read for the current kind. Always all for kinds without namespaces.
  const target = query.kind.namespaced ? scope : ALL_NAMESPACES
  // Scope at the previous read. When the scope changes, reads with a loading indicator rather than
  // as a background re-read.
  const loadedScope = useRef(target)
  // Scope the shown table was read in.
  const tableScope = useRef(target)
  // Remembered refusals for the current kind and scope. whole means nothing at all is readable.
  // Discarded when asked changes.
  const asked = `${reloads}/${changes}`
  const refusals = useRef({
    asked,
    whole: false,
    namespaces: new Map<string, string>(),
  })
  const latest = useRef({ asked, changes })
  // asked and changes when reading last started.
  const readFor = useRef({ asked, changes })
  useEffect(() => {
    latest.current = { asked, changes }
  })
  const refreshQuietly = () => {
    // Does not read again while reading a selected kind, or when the scope changed and it is about
    // to read.
    if (state.loading || loadedScope.current !== target) return
    if (refusals.current.whole && refusals.current.asked === asked) return
    setQuery((current) => ({ kind: current.kind, quiet: true }))
  }
  const interval =
    target.length > MANY_NAMESPACES ? SEARCH_REFRESH_MS : AUTO_REFRESH_MS
  const scheduleRefresh = useAutoRefresh(active, refreshQuietly, interval)
  // A list whose continuation can be received by watch. Reset to null every time reading starts, so
  // the continuation of the previous list is not applied.
  const [watchable, setWatchable] = useState<WatchStart | null>(null)
  const watch = useListWatch(api, connectionId, watchable, active, reloads, {
    apply: (change, at) =>
      setState((current) =>
        current.table === null
          ? current
          : {
              ...current,
              table: applyListChanges(current.table, change, at),
              removed: [...current.removed, ...change.removed],
              readAt: at,
            },
      ),
    confirm: (at) => setState((current) => ({ ...current, readAt: at })),
    refresh: refreshQuietly,
    schedule: scheduleRefresh,
  })
  const mode = useRefreshMode()
  const { fieldsOf, annotationsOf } = useListFields()
  const wanted = listFieldsOf(query.kind, annotationsOf(query.kind)).join()
  // Fields when reading last started.
  const readFields = useRef(wanted)

  useEffect(() => {
    if (held) return
    // When kinds are switched in succession, late results of the previous kind do not overwrite.
    let stale = false
    let cancelRefresh: (() => void) | undefined
    const quiet = query.quiet && loadedScope.current === target
    loadedScope.current = target
    const { asked } = latest.current
    readFor.current = latest.current
    if (!quiet || refusals.current.asked !== asked)
      refusals.current = { asked, whole: false, namespaces: new Map() }
    const refused = refusals.current
    setWatchable(null)
    const fields = fieldsOf(query.kind)
    readFields.current = fields.join()
    if (!quiet) {
      setState((current) => ({ ...current, loading: true, error: "" }))
    }
    readScoped(
      target,
      (namespace) =>
        api.listResources(
          connectionId,
          query.kind,
          undefined,
          undefined,
          namespace,
          fields,
        ),
      refused.namespaces,
      () => stale,
    ).then(
      (read) => {
        if (stale) return
        tableScope.current = target
        const now = Date.now()
        const key = listKey(query.kind, target)
        setState({
          ...read,
          tableKey: key,
          removed: [],
          loading: false,
          error: "",
          refused: false,
          tableAt: now,
          readAt: now,
        })
        const { cursor } = read.table
        if (cursor && target.length < 2)
          setWatchable({
            key,
            kind: query.kind,
            namespace: singleNamespace(target) ?? undefined,
            cursor,
            at: now,
          })
        else cancelRefresh = scheduleRefresh()
      },
      (cause) => {
        if (stale) return
        const forbidden = isForbidden(cause)
        refused.whole =
          forbidden &&
          (target.length < 2 || refused.namespaces.size === target.length)
        setState((current) => ({
          ...current,
          // If reading fails after changing scope, the previous scope's table is not kept
          // (filtering it by the new condition would look like "not found").
          ...(tableScope.current === target ? {} : NOTHING),
          loading: false,
          // For a re-read failure, the UI appends this text after "...: ", so the first letter is
          // not capitalized.
          error: errorMessage(cause),
          refused: forbidden,
        }))
        // Keeps re-reading after a failure. Once reconnected, the list returns.
        if (!refused.whole) cancelRefresh = scheduleRefresh()
      },
    )
    return () => {
      stale = true
      cancelRefresh?.()
    }
  }, [api, connectionId, query, target, scheduleRefresh, held, fieldsOf])

  // When an annotation column is added, re-reads once in the background to read its values (the
  // watch is reopened too).
  useEffect(() => {
    if (readFields.current === wanted) return
    setQuery((current) => ({ kind: current.kind, quiet: true }))
  }, [wanted])

  // Reads once if not yet re-read after a reconnect or a resource change in this tab. A reconnect
  // can change the connection target or user, so lists that were read are re-read too, and watches
  // opened on the previous connection are closed and recreated. While the refresh mode is Paused
  // (no watch), so as not to add unrequested reads, a reconnect reads only lists that could not be
  // read. Changes made while the list was hidden are read when it is shown again. state is in the
  // dependencies to check again for changes made while reading.
  useEffect(() => {
    if (!active || state.loading || readFor.current.asked === asked) return
    if (
      mode === "paused" &&
      readFor.current.changes === changes &&
      state.error === "" &&
      state.gaps.length === 0
    )
      return
    setQuery((current) => ({ kind: current.kind, quiet: true }))
  }, [active, asked, changes, mode, state])

  return {
    kind: query.kind,
    scope,
    ...state,
    // Whether the continuation is being received by watch.
    live: watch.live,
    // Reason the watch was rejected. null if not rejected.
    watchRefusal: watch.refusalOf(state.tableKey),
    // Longest time to wait until it becomes fresh. Infinity while not re-reading automatically.
    wait: watch.live ? WATCH_CONFIRM_MS : refreshWait(mode, interval),
    // Selects a kind. If a scope is passed, changes the filter in the same update (keeps it as is
    // if omitted).
    selectKind: (kind: ResourceKind, next?: NamespaceScope) => {
      // Rows of another kind are not shown under the new kind's heading. When returning to the list
      // in the same operation (selecting a kind from the map), sets loading so as not to stack a
      // re-read for returning.
      setState((current) => ({
        ...current,
        ...NOTHING,
        loading: true,
        error: "",
        refused: false,
      }))
      setQuery({ kind, quiet: false })
      if (next && !sameScope(next, scope)) storeScope(next)
    },
    // Changes the scope to narrow to. Does nothing if the same as now. When the URL to read
    // changes, sets loading in the same update.
    setScope: (next: NamespaceScope) => {
      if (sameScope(next, scope)) return
      if (query.kind.namespaced) {
        setState((current) => ({ ...current, loading: true, error: "" }))
      }
      storeScope(next)
    },
    refresh: () =>
      setQuery((current) => ({ kind: current.kind, quiet: false })),
  }
}
