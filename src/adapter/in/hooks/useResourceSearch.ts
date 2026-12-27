import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  combineScoped,
  type Progress,
  type ScopedTable,
  settleLimited,
} from "@/adapter/in/hooks/read-scoped"
import {
  AUTO_REFRESH_MS,
  SEARCH_REFRESH_MS,
  useAutoRefresh,
} from "@/adapter/in/hooks/useAutoRefresh"
import { useListFields } from "@/adapter/in/hooks/useListFields"
import {
  type NarrowTarget,
  useNarrowedTables,
} from "@/adapter/in/hooks/useNarrowedTables"
import { refreshWait, useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import { ANNOTATION_COLUMN } from "@/domain/key-columns"
import { DERIVED_COLUMNS, derivedColumns } from "@/domain/last-exit"
import { listNow, liveTable } from "@/domain/live-cells"
import {
  ALL_NAMESPACES,
  type CappedKind,
  type NamespaceScope,
  type SearchFailure,
  sameScope,
  scopeKey,
  singleNamespace,
} from "@/domain/namespace-scope"
import { holdsSearch } from "@/domain/reference"
import { isForbidden, RefusedError } from "@/domain/refused"
import {
  isSameKind,
  kindKey,
  NAMESPACE_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceTable,
  type SearchGroup,
  searchableKinds,
} from "@/domain/resource"
import {
  type Label,
  labelKeys,
  labelsOf,
  labelValues,
} from "@/domain/row-labels"
import {
  apiSelectors,
  closeOpen,
  columnsByPrevalence,
  exactNamespaces,
  fieldSelector,
  filterTable,
  formatLabel,
  formatTerm,
  kindNamed,
  losesRowsWithMoreColumns,
  mentionsNamespace,
  parseQuery,
  queryAnnotations,
  queryHints,
  scopedKind,
  scopedKindRange,
  unfinishedLabelKey,
  withKind,
  withOnlyNamespace,
  withoutExactNamespace,
  withTerm,
  writtenKind,
} from "@/domain/search-query"
import { distinctValues, type SuggestSource } from "@/domain/search-suggest"
import type { ClusterApi } from "@/port/cluster-api"

// Wait from finishing typing the namespace= name until reading to verify it exists (or trusting it
// when it cannot be verified). Also used as the wait from finishing typing the kind= value until
// switching the list's kind. Does not read per character.
export const NAMESPACE_CHECK_DELAY_MS = 300

// When searching all kinds, if reading refused kinds per namespace takes more requests than this,
// does not re-read automatically.
export const MAX_SCOPED_REQUESTS = 100

// While reading, shows the read kinds in order. If waiting for an earlier kind keeps read kinds
// from being shown for longer than this, the slow kind is moved to the end of the order (a single
// unresponsive API does not hold back the other results).
export const LATE_KIND_MS = 3_000

interface KindTable {
  kind: ResourceKind
  table: ResourceTable
  cappedIn: readonly string[]
  readAt: number
}

interface SearchIndex {
  // Scope tables was read in (readKey, and its source scope).
  key: string
  scope: NamespaceScope
  // readAt is the time that kind was read (milliseconds). cappedIn are the namespaces cut off at
  // the limit when read per namespace (empty when read with one URL; table.truncated tells that).
  tables: KindTable[]
  // Kinds read contiguously from the head of the order while reading. Only the tail grows later,
  // and shown rows do not move. Moved to tables and emptied once reading finishes.
  arrived: KindTable[]
  // Kinds whose list could not be read, and why (such as no permission).
  failed: SearchFailure[]
  // Whether, searching from all or one namespace, every namespaced kind was refused. Another single
  // namespace might be readable. Not included when only some kinds, such as Secret, are refused.
  refused: boolean
  // The next re-read would take too many requests, so does not re-read automatically.
  manual: boolean
  loading: boolean
  // Number of kinds searched while reading. null for background re-reads.
  progress: Progress | null
  // Number of kinds with results shown when stopped midway. null if there are results for all
  // kinds.
  stopped: Progress | null
  // Time some kind was last read (milliseconds). null if none yet.
  readAt: number | null
}

const EMPTY: SearchIndex = {
  key: "",
  scope: ALL_NAMESPACES,
  tables: [],
  arrived: [],
  failed: [],
  refused: false,
  manual: false,
  loading: false,
  progress: null,
  stopped: null,
  readAt: null,
}

// Remembered refusals (403) for one kind. whole is the reason the all-namespaces URL (or, when
// narrowed to one, that namespace's URL) was refused. namespaces are those refused when read per
// namespace, with reasons.
interface KindRefusals {
  whole: string | null
  namespaces: Map<string, string>
}

// Default search box text when viewing that kind. A trailing space is added so that conditions can
// be typed right after. If kinds has another kind with the same kind name, the kind is written with
// the display name that refers only to it (writtenKind).
const defaultText = (kind: ResourceKind, kinds: readonly ResourceKind[]) =>
  `${formatTerm("kind", writtenKind(kinds, kind))} `

const hasLabelKey = (table: ResourceTable | null, key: string | undefined) =>
  key !== undefined &&
  (table?.rows.some((row) => labelsOf(row)?.has(key)) ?? false)

// Form in which the search text remembered from the previous launch becomes the starting text. If
// it ends with a kind= value, it is read as finished.
function restoredText(text: string): string {
  return scopedKindRange(text)?.end === text.length ? `${text} ` : text
}

// Holds the state of the search box. The query syntax is in domain/search-query.ts. The filter is
// entirely the search box text. By default it holds the kind being viewed, such as kind=Pod. If the
// connected context has a namespace, only at first it also includes that namespace, like kind=Pod
// namespace=x.
// - The query is limited to one kind (kind=x): shows that kind's list and filters by the remaining
//   conditions. Filtering is done on the UI side against the loaded list. However, when limited to
//   some namespaces with namespace=x or (namespace=a OR namespace=b), changes the list's scope with
//   current.setScope and has it read with each namespace's URL. If the kind= value points to
//   another kind, switches the list's kind shortly after typing finishes.
// - Not limited: searches all kinds. The all-kinds lists are not re-read on every input. While
//   tabActive (this tab is on screen), re-reads at a fixed interval.
// - Nothing written, or a kind= value being typed: keeps showing the viewed kind's list unfiltered.
// - An unknown kind finished in kind=: shortly after typing stops, puts it in unknownKind. Shows a
//   message instead of the list.
// Lists hold only the first LIST_LIMIT (5,000) items per kind. Only for kinds cut off at the limit,
// re-reads passing the finished label: and Pod node= to the API server (useNarrowedTables). Lists
// not cut off have all rows, so they are filtered locally without adding requests. When limited to
// one namespace, reads with that namespace's URL. With two or more, to avoid adding requests, reads
// with the all-namespaces URL and filters in the UI, and reads per namespace only the kinds refused
// that way. When now is passed, advances elapsed times (Age and so on) from when read up to that
// time before filtering (so that age<15m does not disagree with the shown values).
export function useResourceSearch(
  api: Pick<ClusterApi, "listResources" | "listNamespaces">,
  connectionId: string,
  // The kind being viewed, its list and the namespace scope narrowing the list (the list hook is
  // the owner). If the query decides another kind, switches with selectKind; if only the scope
  // changed, with setScope.
  current: {
    kind: ResourceKind
    table: ResourceTable | null
    // Time table was read, and whether it is being re-read.
    tableAt?: number | null
    loading?: boolean
    scope: NamespaceScope
    selectKind: (kind: ResourceKind, scope?: NamespaceScope) => void
    setScope: (scope: NamespaceScope) => void
  },
  // Whether this tab is on screen.
  tabActive = true,
  // Listable kinds. The kind= value, all-kinds search and candidates are chosen from these.
  // Recreating it on every render would re-read all kinds, so keep passing the same array.
  kinds: readonly ResourceKind[] = RESOURCE_KINDS,
  // Namespace written in the connected context. Put only into the first search text. Not restored
  // once the user removes it.
  initialNamespace: string | null = null,
  // Number of successful reconnects of this connection. When it advances, revokes the decision not
  // to re-read the Namespace list (a 401 authentication refusal passes after reconnecting).
  reloads = 0,
  // Number of times resources were changed in this tab. When it advances, revokes remembered
  // refused kinds.
  changes = 0,
  now: number | null = null,
  // Search text remembered from the previous launch. null if not remembered. Namespaces written in
  // it are read from the start without checking existence (reading the all-namespaces URL would get
  // users with permissions only within namespaces refused on every launch).
  restored: string | null = null,
) {
  const { fieldsOf, annotationsOf, fieldsKeyOf } = useListFields()
  const [text, setText] = useState(() => {
    if (restored !== null) return restoredText(restored)
    return initialNamespace === null
      ? defaultText(current.kind, kinds)
      : `${defaultText(current.kind, kinds)}${formatTerm("namespace", initialNamespace)} `
  })
  // Characters being composed by Japanese input, and characters read as a reference (such as a
  // pasted kubectl command). Only shown in the search box, not used for searching.
  const [draft, setDraft] = useState<string | null>(null)
  // Text on which Enter was pressed. Until more is typed, the last word is also read as finished.
  const [submitted, setSubmitted] = useState<string | null>(null)
  const write = (next: string) => {
    setDraft(null)
    setSubmitted(null)
    setText(next)
  }
  const finished = submitted === text ? `${closeOpen(text)} ` : text
  const searchable = useMemo(() => searchableKinds(kinds), [kinds])
  const [index, setIndex] = useState<SearchIndex>(EMPTY)
  // Namespaces known to exist. Listed in candidates and also used to judge whether narrowing on the
  // API server side is allowed. The context's namespace is added without checking, as with Show
  // resources in (some users can read lists only in that namespace).
  const [namespaces, setNamespaces] = useState<string[]>(() =>
    initialNamespace === null ? [] : [initialNamespace],
  )
  const knowNamespace = (name: string) =>
    setNamespaces((existing) =>
      existing.includes(name) ? existing : [...existing, name],
    )
  // Whether the Namespace list was cut off at the limit. If so, names not in the list are also
  // checked for existence.
  const [namespacesTruncated, setNamespacesTruncated] = useState(false)
  // Whether the Namespace list is being read. Not read again on every re-entry.
  const namespacesLoading = useRef(false)
  // Whether the last attempt to read the Namespace list failed. While unreadable, a finished
  // namespace= name is trusted and filtered by.
  const [namespacesUnreadable, setNamespacesUnreadable] = useState(false)
  // Names trusted when the list could not be read. Not added to namespaces, so that mistyped names
  // do not stay in candidates.
  const [trusted, setTrusted] = useState<readonly string[]>(() =>
    restored === null ? [] : (exactNamespaces(parseQuery(restored)) ?? []),
  )
  // Whether the Namespace list was refused with a failure that will not pass on re-read (such as
  // missing permissions; judged by Rust's retryable). If refused, it is not re-read on re-entry for
  // this connection (requests that will be refused and failure rows in the Operation Log would pile
  // up on every entry).
  const namespacesGaveUp = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloads is the reconnect signal
  useEffect(() => {
    namespacesGaveUp.current = false
  }, [reloads])
  // Incremented every time a re-read of all kinds' lists is requested.
  const [generation, setGeneration] = useState(0)
  // Whether the next re-read is a background one. Background re-reads show no loading indicator.
  const quiet = useRef(false)
  // Stops the current reading and shows results of finished kinds only.
  const stopReading = useRef(() => {})
  // Re-read stopped midway (count and scope). A late list of kinds and the like does not restart
  // the stopped read.
  const stoppedRead = useRef("")
  // Kinds moved to the end of the order for being slow to read (kindKey, in the order moved).
  // Background re-reads also keep the display order.
  const lateKinds = useRef<string[]>([])
  // Scope being read (readKey). null if not reading.
  const readingKey = useRef<string | null>(null)
  // Remembered refused kinds. Keys are kindKey. Discarded when the search scope (key) or what was
  // requested (asked) changes.
  const asked = `${reloads}/${changes}`
  const refusals = useRef({
    key: "",
    asked,
    kinds: new Map<string, KindRefusals>(),
    // There is nothing that can be re-read in the background, or it takes too many requests.
    halted: false,
  })
  // Fields requested in the all-kinds search, and fields when reading last started.
  const wantedFields = fieldsKeyOf(searchable)
  const readFields = useRef(wantedFields)
  const latestFields = useRef(wantedFields)
  const latestAsked = useRef({ asked, changes })
  // asked and changes when reading last started.
  const readFor = useRef({ asked, changes })
  useEffect(() => {
    latestAsked.current = { asked, changes }
    latestFields.current = wantedFields
  })
  const scheduleRefresh = useAutoRefresh(
    tabActive,
    () => {
      if (refusals.current.halted && refusals.current.asked === asked) return
      quiet.current = true
      setGeneration((existing) => existing + 1)
    },
    SEARCH_REFRESH_MS,
  )

  // Kind the query decides. While the kind= value is being typed (kind=Po), keeps showing the
  // current list until the kind is decided.
  const scope = scopedKind(text)
  // Looks at the viewed kind first. When another group also has a kind with the same kind name,
  // does not move from the one chosen in the list on the left.
  const pinned =
    scope === null ? null : kindNamed([current.kind, ...kinds], scope)
  // Column names read as fields. Columns of the viewed table and of the loaded all-kinds tables.
  // Columns the UI adds are only those the kind has, if a kind is decided (writing images= for a
  // kind without it gives a message that it is not a field). For kinds showing annotation columns,
  // annotation:<key> is read as a field. If no kind is decided, read if any kind shows it.
  const annotationKey = (pinned === null ? searchable : [pinned])
    .flatMap(annotationsOf)
    .join("\n")
  const columns = useMemo(
    () => [
      ...new Set([
        ...(pinned === null
          ? DERIVED_COLUMNS
          : derivedColumns(pinned).map(({ name }) => name)),
        ...[
          ...(current.table ? [current.table] : []),
          ...index.tables.map(({ table }) => table),
          ...index.arrived.map(({ table }) => table),
        ].flatMap((table) => [...table.columns, ...(table.wideColumns ?? [])]),
        ...(annotationKey === "" ? [] : annotationKey.split("\n")).map(
          (key) => ANNOTATION_COLUMN + key,
        ),
      ]),
    ],
    [pinned, current.table, index.tables, index.arrived, annotationKey],
  )
  // A half-typed label:ap does not filter until it becomes a key present in the read rows (so as
  // not to empty the list while typing a key).
  const tail = unfinishedLabelKey(finished)
  const tailKey = tail?.key
  const keyInList = useMemo(
    () => hasLabelKey(current.table, tailKey),
    [current.table, tailKey],
  )
  const keyKnown = useMemo(
    () =>
      keyInList ||
      index.tables.some(({ table }) => hasLabelKey(table, tailKey)),
    [keyInList, index.tables, tailKey],
  )
  const readText = (known: boolean) =>
    tail && !known ? text.slice(0, tail.start) : text
  const queryText = readText(keyKnown)
  // If more columns do not change the reading, keeps the same value (so as not to re-judge every
  // row each time a kind arrives).
  const parsed = useMemo(
    () => parseQuery(queryText, columns),
    [queryText, columns],
  )
  const queryKey = JSON.stringify(parsed)
  // biome-ignore lint/correctness/useExhaustiveDependencies: keeps using the previous value if the contents are the same
  const query = useMemo(() => parsed, [queryKey])
  // A query that does not decide a kind searches all kinds. While nothing is written, does not
  // search. Using the all-kinds table columns for judgment would make a valueless status: go back
  // and forth between ALL and a string every time reading finishes, repeating re-reads.
  const searchingAll =
    scope === null &&
    parseQuery(readText(keyInList), [
      ...DERIVED_COLUMNS,
      ...(current.table?.columns ?? []),
      ...(current.table?.wideColumns ?? []),
    ]).type !== "all"
  // Whether the kind= value points to a kind other than the viewed one. The list is not switched
  // until typing finishes, so meanwhile it is treated as mid-typing (filtering the previous kind's
  // list by the new kind's condition matches nothing).
  const switching = pinned !== null && !isSameKind(pinned, current.kind)
  // Whether, within the viewed kind, there are conditions beyond the kind specification.
  const narrowed = pinned !== null && !switching && query.type !== "field"
  // Narrows and reads only once it is a name known to exist. Does not narrow on a half-typed
  // namespace=ku. When the Namespace list could not be read, trusts a finished name.
  const wanted = exactNamespaces(query)
  const isKnown = (names: NamespaceScope) =>
    names.every((name) => namespaces.includes(name) || trusted.includes(name))
  const known = wanted !== null && isKnown(wanted)
  const lastReadScope = useRef<NamespaceScope>(ALL_NAMESPACES)
  // Scope the search text decides for reading the list and the all-kinds search. Narrows only when
  // every name is known to exist. While the Namespace list cannot be read and waiting to trust the
  // typed name, stays as before. Removing it would re-read with the all-namespaces URL and be
  // refused for users with permissions only within namespaces. While the right side of an OR is
  // being typed (namespace=a OR n), the scope is undetermined, so it likewise stays as before until
  // typing stops.
  const [settledText, setSettledText] = useState(text)
  useEffect(() => {
    if (!namespacesUnreadable) return
    const timer = setTimeout(
      () => setSettledText(text),
      NAMESPACE_CHECK_DELAY_MS,
    )
    return () => clearTimeout(timer)
  }, [namespacesUnreadable, text])
  const undecided = (written: string) => {
    if (!namespacesUnreadable || written === settledText) return false
    const parsed = parseQuery(written, columns)
    return exactNamespaces(parsed) === null && mentionsNamespace(parsed)
  }
  const scopeToRead = (written: string): NamespaceScope => {
    if (undecided(written)) return lastReadScope.current
    const named = exactNamespaces(parseQuery(written, columns))
    if (named === null) return ALL_NAMESPACES
    if (isKnown(named)) return named
    return namespacesUnreadable ? lastReadScope.current : ALL_NAMESPACES
  }
  const readScope = scopeToRead(text)
  // The scope is recreated on every render, so a string is passed to effect dependencies.
  const readKey = scopeKey(readScope)
  useEffect(() => {
    lastReadScope.current = readScope
  })

  // Latest current, used for switching the list's kind and namespace. current is recreated on every
  // render, so it is not put in effect dependencies.
  const latest = useRef(current)
  useEffect(() => {
    latest.current = current
  })
  // If the kind= value points to another kind, switches the list after typing stops. Switching per
  // character would read the list even at kind=PersistentVolume while typing
  // kind=PersistentVolumeClaim. Passes the namespace too, reading only once when kind and namespace
  // change together.
  useEffect(() => {
    if (!switching || pinned === null) return
    const timer = setTimeout(
      () => latest.current.selectKind(pinned, lastReadScope.current),
      NAMESPACE_CHECK_DELAY_MS,
    )
    return () => clearTimeout(timer)
  }, [switching, pinned])
  // The value finished in kind= (followed by a space or another word) when it is no known kind.
  // null while typing (kind=Po) and when the value is empty.
  const range = scopedKindRange(text)
  const unknownWritten =
    scope !== null &&
    scope !== "" &&
    pinned === null &&
    range !== null &&
    range.end < text.length
      ? text.slice(range.start + "kind=".length, range.end).replace(/"/g, "")
      : null
  // If only the namespace changed and not the kind, changes the list's namespace. While switching
  // kinds, the switch above passes it together. While searching all kinds and while an unknown kind
  // is written, does not change the hidden list's namespace (changing it would re-read while
  // hidden).
  const followsNamespace =
    !searchingAll && !switching && unknownWritten === null
  // biome-ignore lint/correctness/useExhaustiveDependencies: compares again when the list's scope changes (current is read from latest)
  useEffect(() => {
    if (followsNamespace && !sameScope(readScope, latest.current.scope))
      latest.current.setScope(readScope)
  }, [followsNamespace, readKey, current.scope])

  // As with kind switching, shows the message after typing stops. While rewriting a value, such as
  // kind=S web, each character is judged as finished, so showing it right away would make the list
  // disappear and reappear. When starting with the remembered search's kind unknown, shows the
  // message without waiting (so as not to flash another kind's list).
  const [unknownShown, setUnknownShown] = useState<string | null>(() =>
    restored === null ? null : unknownWritten,
  )
  useEffect(() => {
    if (unknownWritten === null) {
      setUnknownShown(null)
      return
    }
    const timer = setTimeout(
      () => setUnknownShown(unknownWritten),
      NAMESPACE_CHECK_DELAY_MS,
    )
    return () => clearTimeout(timer)
  }, [unknownWritten])
  const unknownKind =
    unknownWritten !== null && unknownShown === unknownWritten
      ? unknownWritten
      : null
  const namespacePending =
    followsNamespace && !sameScope(readScope, current.scope)

  // Writing that may not be read as written. A non-field x=y is shown only when it can be judged by
  // the viewed kind's table columns. While switching kinds it would be judged by the previous
  // kind's columns, and right after switching there is no table and every field looks unknown.
  // While searching all kinds too, columns are incomplete until reading finishes, so it is not
  // shown.
  const knowsFields = pinned !== null && !switching && current.table !== null
  const hints = useMemo(
    () =>
      queryHints(finished, columns).filter(
        (hint) => knowsFields || hint.type !== "unknown-field",
      ),
    [finished, columns, knowsFields],
  )

  // Per annotation condition, when searching all kinds, the searchable kinds that show the
  // annotation column.
  const annotationScopes =
    pinned !== null
      ? []
      : queryAnnotations(finished, columns).map((key) => ({
          key,
          kinds: searchable
            .filter((kind) => annotationsOf(kind).includes(key))
            .map(({ label }) => label),
        }))

  // When the Namespace list is cut off, later namespaces are not in the list. A name not in the
  // list is read, one item by name, after typing finishes, to verify it exists. When the list could
  // not be read, there is no way to verify, so a finished name is trusted as is. Names whose
  // existence check finished. Also put in when it did not exist or could not be checked (to stop
  // waiting).
  const [checked, setChecked] = useState<string | null>(null)
  const wantedKey = wanted === null ? null : scopeKey(wanted)
  // biome-ignore lint/correctness/useExhaustiveDependencies: wanted is recreated on every render, so it is compared by wantedKey
  useEffect(() => {
    if (
      !(namespacesTruncated || namespacesUnreadable) ||
      wanted === null ||
      known
    )
      return
    let stale = false
    const timer = setTimeout(() => {
      if (namespacesUnreadable) {
        setTrusted(wanted)
        return
      }
      const unknown = wanted.filter((name) => !namespaces.includes(name))
      settleLimited(
        unknown.map(
          (name) => () =>
            api.listResources(
              connectionId,
              NAMESPACE_KIND,
              fieldSelector("metadata.name", name),
            ),
        ),
        () => stale,
      ).then((results) => {
        if (stale) return
        setChecked(wantedKey)
        const found = unknown.filter((name, at) => {
          const result = results[at]
          return (
            result.status === "fulfilled" &&
            result.value.rows.some((row) => row.name === name)
          )
        })
        if (found.length > 0)
          setNamespaces((existing) => [...new Set([...existing, ...found])])
      })
    }, NAMESPACE_CHECK_DELAY_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [
    api,
    connectionId,
    namespacesTruncated,
    namespacesUnreadable,
    wantedKey,
    known,
  ])

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-reads when generation changes
  useEffect(() => {
    const silently = quiet.current
    quiet.current = false
    // On leaving the all-kinds search, discards the read lists. If kept, their columns would mix
    // into candidates and field judgment.
    if (!searchingAll) {
      stoppedRead.current = ""
      readingKey.current = null
      setIndex(EMPTY)
      return
    }
    const round = `${generation} ${readKey}`
    if (stoppedRead.current === round) return
    stoppedRead.current = ""
    // Results arriving after the search stopped do not overwrite the results of the next search.
    let stale = false
    let cancelRefresh: (() => void) | undefined
    const searched =
      readScope.length === 0
        ? searchable
        : searchable.filter((kind) => kind.namespaced)
    const total = searched.length
    // When re-reading while still reading the same scope (such as after a bulk delete from partial
    // results), keeps the shown rows and order and replaces from the re-read kinds.
    const resumes = readingKey.current === readKey
    readingKey.current = readKey
    if (!silently) {
      if (!resumes) lateKinds.current = []
      setIndex((existing) => ({
        ...existing,
        // If the previous scope does not include the current one, the previous results are only
        // partial, so they are not shown.
        ...(!(
          existing.scope.length === 0 ||
          (readScope.length > 0 &&
            readScope.every((name) => existing.scope.includes(name)))
        ) && { key: "", tables: [], failed: [] }),
        arrived: resumes ? existing.arrived : [],
        loading: true,
        progress: { done: 0, total },
        stopped: null,
      }))
    } else if (!resumes) {
      setIndex((existing) =>
        existing.arrived.length > 0 ? { ...existing, arrived: [] } : existing,
      )
    }
    let halted = false
    const halting = new Promise<void>((resolve) => {
      stopReading.current = () => {
        halted = true
        resolve()
      }
    })
    // Results per kind. Same order as searched; kinds not finished yet are missing.
    const results: PromiseSettledResult<ScopedTable>[] = []
    const readTimes: number[] = []
    let done = 0
    // Display order (positions in searched). Slow kinds go to the end.
    const isLate = (at: number) =>
      lateKinds.current.includes(kindKey(searched[at]))
    const inOrder = () => {
      const places = searched.map((_, at) => at)
      return [
        ...places.filter((at) => !isLate(at)),
        ...lateKinds.current.flatMap((key) =>
          places.filter((at) => kindKey(searched[at]) === key),
        ),
      ]
    }
    let ready = 0
    let lateTimer: ReturnType<typeof setTimeout> | undefined
    // Publishes the kinds finished contiguously from the head of the order.
    const publish = () => {
      const order = inOrder()
      const waiting = order.findIndex((at) => !results[at])
      const reached = waiting < 0 ? order.length : waiting
      const advanced = reached > ready
      // On progress, restarts the wait time for the next kind.
      if (advanced) {
        clearTimeout(lateTimer)
        lateTimer = undefined
      }
      ready = reached
      const last = order.reduce((end, at, i) => (results[at] ? i : end), -1)
      if (last > reached)
        lateTimer ??= setTimeout(() => {
          lateTimer = undefined
          if (stale || halted) return
          const now = inOrder()
          const end = now.reduce(
            (found, at, i) => (results[at] ? i : found),
            -1,
          )
          const slow = now
            .slice(0, end)
            .filter((at) => !results[at])
            .map((at) => kindKey(searched[at]))
          lateKinds.current = [
            ...lateKinds.current.filter((key) => !slow.includes(key)),
            ...slow,
          ]
          publish()
        }, LATE_KIND_MS)
      const progress = { done, total }
      // When a background re-read is replaced by a read showing progress, continues counting. Kinds
      // not yet re-read keep showing the previously arrived table.
      setIndex((existing) =>
        existing.progress
          ? {
              ...existing,
              progress,
              arrived: advanced
                ? order.flatMap((at, i): KindTable[] => {
                    const result = i < reached ? results[at] : undefined
                    return result?.status === "fulfilled"
                      ? [
                          {
                            kind: searched[at],
                            table: result.value.table,
                            cappedIn: result.value.cappedIn,
                            readAt: readTimes[at],
                          },
                        ]
                      : existing.arrived.filter(({ kind }) =>
                          isSameKind(kind, searched[at]),
                        )
                  })
                : existing.arrived,
            }
          : existing,
      )
    }
    const finish = (at: number, result: PromiseSettledResult<ScopedTable>) => {
      if (stale || halted) return
      results[at] = result
      readTimes[at] = Date.now()
      done += 1
      publish()
    }
    const { asked } = latestAsked.current
    readFor.current = latestAsked.current
    readFields.current = latestFields.current
    if (
      !silently ||
      refusals.current.key !== readKey ||
      refusals.current.asked !== asked
    )
      refusals.current = {
        key: readKey,
        asked,
        kinds: new Map(),
        halted: false,
      }
    const memory = refusals.current
    const refusalsOf = (kind: ResourceKind) => {
      const known = memory.kinds.get(kindKey(kind)) ?? {
        whole: null,
        namespaces: new Map<string, string>(),
      }
      memory.kinds.set(kindKey(kind), known)
      return known
    }
    const only = singleNamespace(readScope) ?? undefined
    // Requests the same fields as the list on the left (so that label: and lastexit: can filter;
    // API server responses do not grow).
    const listed = (kind: ResourceKind, namespace?: string) =>
      api.listResources(
        connectionId,
        kind,
        undefined,
        undefined,
        namespace,
        fieldsOf(kind),
      )
    const readKinds = async () => {
      // First reads with one URL per kind. Kinds refused before are not requested.
      await settleLimited(
        searched.map((kind, at) => async () => {
          const known = refusalsOf(kind)
          try {
            if (known.whole !== null) throw new RefusedError(403, known.whole)
            const table = await listed(kind, only)
            finish(at, {
              status: "fulfilled",
              value: { table, gaps: [], cappedIn: [] },
            })
          } catch (reason) {
            if (known.whole === null && isForbidden(reason))
              known.whole = String(reason)
            // When limited to two or more namespaces, goes on to read refused kinds per namespace.
            if (readScope.length < 2 || known.whole === null)
              finish(at, { status: "rejected", reason })
          }
        }),
        () => stale || halted,
      )
      if (readScope.length < 2 || stale || halted) return
      // Lines up the kind and namespace pairs in one sequence, keeping the current limit on
      // concurrent reads.
      const refused = searched.flatMap((kind, at) => {
        const known = refusalsOf(kind)
        return known.whole === null
          ? []
          : [
              {
                at,
                known,
                asked: readScope.filter((name) => !known.namespaces.has(name)),
                read: new Map<string, PromiseSettledResult<ResourceTable>>(),
              },
            ]
      })
      const combine = ({
        at,
        known,
        asked,
        read,
      }: (typeof refused)[number]) => {
        if (read.size < asked.length) return
        try {
          finish(at, {
            status: "fulfilled",
            value: combineScoped(readScope, read, known.namespaces),
          })
        } catch (reason) {
          finish(at, { status: "rejected", reason })
        }
      }
      // A kind refused before in every namespace is settled without requesting.
      for (const entry of refused) combine(entry)
      await settleLimited(
        refused.flatMap((entry) =>
          entry.asked.map((namespace) => async () => {
            try {
              const value = await listed(searched[entry.at], namespace)
              entry.read.set(namespace, { status: "fulfilled", value })
            } catch (reason) {
              entry.read.set(namespace, { status: "rejected", reason })
            }
            combine(entry)
          }),
        ),
        () => stale || halted,
      )
    }
    Promise.race([readKinds(), halting]).then(() => {
      clearTimeout(lateTimer)
      if (stale) return
      readingKey.current = null
      const cut = halted && done < total
      if (cut) stoppedRead.current = round
      // Number of per-namespace requests for the next background re-read, and whether anything
      // readable remains.
      const kinds = searched.map(refusalsOf)
      const scoped = kinds.reduce(
        (sum, { whole, namespaces }) =>
          whole === null || readScope.length < 2
            ? sum
            : sum + readScope.length - namespaces.size,
        0,
      )
      const manual = scoped > MAX_SCOPED_REQUESTS
      memory.halted =
        cut ||
        manual ||
        (scoped === 0 && kinds.every(({ whole }) => whole !== null))
      const now = Date.now()
      setIndex((existing) => {
        // Kinds unreadable on a background re-read, and kinds not yet re-read when stopped, keep
        // the list read before in the same scope (treated as the list is).
        const kept = (kind: ResourceKind, at: number) => {
          const same = (entry: KindTable) => isSameKind(entry.kind, kind)
          const before =
            (silently || !results[at]) && existing.key === readKey
              ? existing.tables.filter(same)
              : []
          // When replaced by a re-read during the first reading and stopped there, the table shown
          // partway is kept.
          return before.length > 0 || results[at]
            ? before
            : existing.arrived.filter(same)
        }
        const tables = inOrder().flatMap((at): KindTable[] => {
          const kind = searched[at]
          const result = results[at]
          return result?.status === "fulfilled"
            ? [
                {
                  kind,
                  table: result.value.table,
                  cappedIn: result.value.cappedIn,
                  readAt: now,
                },
              ]
            : kept(kind, at)
        })
        const covered =
          done +
          searched.filter((kind, at) => !results[at] && kept(kind, at)[0])
            .length
        return {
          key: readKey,
          scope: readScope,
          tables,
          arrived: [],
          // Even if some kinds, or some namespaces of a kind, cannot be read, shows the results
          // that could be read.
          failed: results.flatMap((result, at): SearchFailure[] =>
            result.status === "rejected"
              ? [
                  {
                    kind: searched[at].label,
                    reason: String(result.reason),
                    refused: isForbidden(result.reason),
                    keptFrom: silently
                      ? existing.tables.find(({ kind }) =>
                          isSameKind(kind, searched[at]),
                        )?.readAt
                      : undefined,
                  },
                ]
              : result.value.gaps.map((gap) => ({
                  ...gap,
                  kind: searched[at].label,
                  refused: refusalsOf(searched[at]).namespaces.has(
                    gap.namespace,
                  ),
                })),
          ),
          refused:
            readScope.length < 2 &&
            searched.every(
              (kind) => !kind.namespaced || refusalsOf(kind).whole !== null,
            ),
          manual: manual || cut,
          loading: false,
          progress: null,
          stopped: cut && covered < total ? { done: covered, total } : null,
          // Results that keep the previous list are shown as of the time they were read before.
          readAt:
            covered === done &&
            results.some(({ status }) => status === "fulfilled")
              ? now
              : silently || covered > done
                ? (existing.readAt ??
                  tables.reduce<number | null>(
                    (oldest, { readAt }) => Math.min(oldest ?? readAt, readAt),
                    null,
                  ))
                : null,
        }
      })
      if (!memory.halted) cancelRefresh = scheduleRefresh()
    })
    return () => {
      stale = true
      clearTimeout(lateTimer)
      cancelRefresh?.()
    }
  }, [
    api,
    connectionId,
    searchable,
    searchingAll,
    readKey,
    generation,
    scheduleRefresh,
    fieldsOf,
  ])
  const mode = useRefreshMode()
  // Reads once if not yet re-read after a reconnect or a resource change in this tab. For a
  // reconnect while the refresh mode is Paused, reads only if something was unreadable (same as the
  // list, useResourceList). index is in the dependencies to check again for changes made while
  // reading.
  useEffect(() => {
    if (!tabActive || !searchingAll || index.loading) return
    if (readFor.current.asked === asked) return
    if (
      mode === "paused" &&
      readFor.current.changes === changes &&
      index.failed.length === 0
    )
      return
    quiet.current = true
    setGeneration((existing) => existing + 1)
  }, [tabActive, searchingAll, asked, changes, mode, index])

  // When an annotation column is added, re-reads once in the background to read its values (same as
  // the list, useResourceList). The requested fields also change when the list of kinds changes, so
  // after stopping midway, waits for Refresh.
  useEffect(() => {
    if (stoppedRead.current !== "") return
    if (!tabActive || !searchingAll || readFields.current === wantedFields)
      return
    quiet.current = true
    setGeneration((existing) => existing + 1)
  }, [tabActive, searchingAll, wantedFields])

  // Among kinds cut off at the limit, those re-read passing the finished conditions to the API
  // server.
  const capped = searchingAll
    ? index.tables
        .filter(({ table }) => table.truncated)
        .map(({ kind, cappedIn }) => ({
          kind,
          // With two or more namespaces, a kind that could be read with the cluster-wide URL is
          // read with the cluster-wide URL even with conditions.
          scope:
            cappedIn.length > 0 || (readScope.length === 1 && kind.namespaced)
              ? readScope
              : ALL_NAMESPACES,
        }))
    : pinned !== null &&
        !switching &&
        !namespacePending &&
        !current.loading &&
        current.table?.truncated
      ? [
          {
            kind: current.kind,
            scope: current.kind.namespaced ? current.scope : ALL_NAMESPACES,
          },
        ]
      : []
  const targets = capped.flatMap((target): NarrowTarget[] => {
    const selectors = apiSelectors(finished, target.kind)
    return selectors ? [{ ...target, selectors }] : []
  })
  // Whether finishing the trailing word allows searching beyond the limit.
  const unfinished = capped.some(
    ({ kind }) =>
      JSON.stringify(apiSelectors(`${closeOpen(text)} `, kind)) !==
      JSON.stringify(apiSelectors(finished, kind)),
  )
  const beyond = useNarrowedTables(api, connectionId, targets, {
    active: tabActive,
    interval: searchingAll ? SEARCH_REFRESH_MS : AUTO_REFRESH_MS,
    reloads,
    changes,
  })
  const narrowedKinds = beyond.kinds
  const served = searchingAll ? null : beyond.of(current.kind)

  // Results searched from all kinds. Held per found kind with that kind's columns (shown the same
  // way as kubectl get all).
  const advance = useCallback(
    (table: ResourceTable, readAt: number | null) =>
      now === null
        ? table
        : liveTable(table, readAt, listNow(table, readAt, now)),
    [now],
  )
  // Cache of filtered tables. Does not re-judge rows of previously arrived kinds every time one
  // kind arrives.
  // biome-ignore lint/correctness/useExhaustiveDependencies: discarded when conditions or time change
  const filtered = useMemo(
    () => new WeakMap<ResourceTable, ResourceTable>(),
    [advance, query],
  )
  const groupsOf = useCallback(
    (tables: readonly KindTable[]): SearchGroup[] =>
      tables
        .map(({ kind, table, readAt }) => {
          const read = narrowedKinds.get(kindKey(kind))?.read
          const source = read?.table ?? table
          const known = filtered.get(source)
          if (known) return { kind, table: known }
          const matched = filterTable(
            advance(source, read?.readAt ?? readAt),
            kind,
            query,
          )
          filtered.set(source, matched)
          return { kind, table: matched }
        })
        .filter((group) => group.table.rows.length > 0),
    [narrowedKinds, filtered, advance, query],
  )
  // While reading, shows previous results if any, otherwise shows from the kinds that have arrived.
  // Rows that might drop out once the remaining kinds are read (NOT with an undetermined reading,
  // and a label being typed) are not shown until reading finishes.
  const firm =
    (tail === null || keyKnown) && !losesRowsWithMoreColumns(queryText, columns)
  const kept = useMemo(
    () => (searchingAll ? groupsOf(index.tables) : []),
    [searchingAll, groupsOf, index.tables],
  )
  const arrived = useMemo(
    () => (searchingAll && firm ? groupsOf(index.arrived) : []),
    [searchingAll, firm, groupsOf, index.arrived],
  )
  const partial = kept.length === 0 && arrived.length > 0
  const found = partial ? arrived : kept
  // Filters the viewed kind's table by the query. When searching beyond the limit too, applies the
  // same conditions to the pages read.
  const filter = useCallback(
    (table: ResourceTable) =>
      narrowed
        ? filterTable(
            table,
            current.kind,
            // So that the list does not become empty even when Nodes or the like is selected with
            // the default namespace= still in place.
            current.kind.namespaced ? query : withoutExactNamespace(query),
          )
        : table,
    [current.kind, narrowed, query],
  )
  // The viewed kind's list filtered by the query. Applies the local judgment again to rows read
  // with conditions too.
  const base = served?.read?.table ?? current.table
  const baseAt = served?.read?.readAt ?? current.tableAt ?? null
  const table = useMemo(
    () => base && filter(advance(base, baseAt)),
    [base, baseAt, advance, filter],
  )

  const rowsNow = useMemo(
    () => (base && now !== null ? listNow(base, baseAt, now) : null),
    [base, baseAt, now],
  )

  // Namespaces where at least one row could be read with a narrowed scope, on a connection that
  // cannot read the Namespace list. The caller remembers them and lists them in candidates.
  const readRows = !namespacesUnreadable
    ? []
    : searchingAll
      ? index.tables.flatMap(({ table }) => table.rows)
      : !current.loading && sameScope(readScope, current.scope)
        ? (current.table?.rows ?? [])
        : []
  const readNamespaces = readScope.filter((name) =>
    readRows.some((row) => row.namespace === name),
  )

  // Source of search box candidates. Values are taken from what appears in the scope currently
  // searched (the viewed kind or all kinds). Built from tables before conditions were passed to the
  // API server, so that other values can still be re-chosen after reading with conditions.
  const source = useMemo<SuggestSource>(() => {
    const found =
      searchingAll && index.tables.length > 0
        ? index.tables
        : current.table
          ? [{ kind: current.kind, table: current.table }]
          : []
    const tables = found.map(({ table: searched }) => searched)
    // Values of columns the UI adds are built from rows of kinds that have the column. Columns with
    // no values at all are not candidates.
    const derived = new Map<string, Set<string>>()
    for (const { kind, table: searched } of found)
      for (const column of derivedColumns(kind))
        for (const row of searched.rows) {
          const values = derived.get(column.name) ?? new Set()
          for (const value of column.suggested(row)) values.add(value)
          if (values.size > 0) derived.set(column.name, values)
        }
    const wide = columnsByPrevalence(
      tables.map((table) => ({ ...table, columns: table.wideColumns ?? [] })),
    )
    const rows = function* () {
      for (const table of tables) yield* table.rows
    }
    return {
      // Until loaded, shows the namespaces appearing in the current list.
      namespaces:
        namespaces.length > 0
          ? namespaces
          : distinctValues(tables, "namespace", Number.POSITIVE_INFINITY),
      kinds,
      columns: [
        ...new Set([
          ...columnsByPrevalence(tables),
          ...derived.keys(),
          ...wide,
        ]),
      ],
      valuesOf: (name) =>
        [
          ...new Set([
            ...(derived.get(name) ?? []),
            ...distinctValues(tables, name),
          ]),
        ].sort(),
      labelKeys: () => labelKeys(rows()),
      labelValues: (key) => labelValues(rows(), key),
    }
  }, [
    searchingAll,
    index.tables,
    current.table,
    current.kind,
    namespaces,
    kinds,
  ])

  // Text with only the kind term rewritten. When a finished condition ends up at the end, a
  // trailing space keeps it finished.
  const rewriteKind = (kind: string | null) => {
    const next = withKind(finished, kind)
    const written =
      /\s$/.test(finished) || scopedKindRange(finished)?.end === finished.length
    return written && next !== "" && !/\s$/.test(next) ? `${next} ` : next
  }

  // Replaces the whole search text and re-reads. known are namespaces trusted without verifying
  // existence.
  const openSearch = (next: string, known: readonly string[]) => {
    write(next)
    for (const name of known) knowNamespace(name)
    setGeneration((existing) => existing + 1)
  }

  // Reads namespaces to list in candidates. If unreadable, there are no candidates, and a finished
  // namespace= name is trusted and filtered by. A connection refused with a failure that will not
  // pass on re-read (such as missing permissions; judged by Rust) is not re-read. Other failures
  // (5xx, network, timeout) are re-read on the next entry.
  const loadNamespaces = () => {
    if (namespacesLoading.current || namespacesGaveUp.current) return
    namespacesLoading.current = true
    const unreadable = () => {
      namespacesLoading.current = false
      setNamespacesUnreadable(true)
    }
    api.listNamespaces(connectionId).then((listed) => {
      if (listed.kind === "rejected") {
        namespacesGaveUp.current = !listed.retryable
        unreadable()
        return
      }
      namespacesLoading.current = false
      const names = [...listed.names]
      // If the list is cut off, keeps the later namespaces that were verified and added. Removing
      // them would drop the filter and re-read.
      setNamespaces((existing) =>
        listed.truncated
          ? [...new Set([...names, ...existing])].sort()
          : names.sort(),
      )
      setNamespacesTruncated(listed.truncated)
      setNamespacesUnreadable(false)
      // When the list is cut off, trusted names may not be in the list. Removing them would re-read
      // with the all-namespaces URL.
      if (!listed.truncated) setTrusted([])
    }, unreadable)
  }

  return {
    // Text shown in the search box.
    text: draft ?? text,
    // Source text of the shown results. While composing with Japanese input, the text from before
    // composition started.
    appliedText: text,
    query,
    // Whether in the default state (showing the viewed kind unfiltered). Decided not by exact text
    // match but by whether nothing other than the kind term is written and that term points to the
    // viewed kind. Even if a CRD with the same kind name is found later and the way the default
    // text is written (writtenKind) changes, a search the user has not changed is treated as still
    // default.
    isDefault:
      draft === null &&
      pinned !== null &&
      !switching &&
      withKind(text, null).trim() === "",
    searchingAll,
    // Whether all kinds have been read in the current scope and groups is that result
    // (distinguished from the empty result before reading starts).
    settled:
      searchingAll &&
      !index.loading &&
      index.key === readKey &&
      index.readAt !== null,
    // The namespace the search text decided has not been passed to the list yet (passed on the next
    // render). Meanwhile the list is from the previous filter, so it is treated as loading. While
    // typing a kind= value too, the namespace= filter continues (removing it would re-read with the
    // all-namespaces URL).
    namespacePending,
    // The shown list or message has not yet caught up with the search text: while waiting to switch
    // kinds, while waiting to show the unknown kind message, while a trailing kind= value has not
    // decided a kind (kind=Dep, typos), while the namespace has not yet been passed to the list,
    // while the scope is undetermined because the right side of an OR is being typed, while
    // verifying the existence of a name not in a cut-off Namespace list.
    pending:
      switching ||
      (unknownWritten !== null && unknownKind === null) ||
      (scope !== null &&
        scope !== "" &&
        pinned === null &&
        unknownWritten === null) ||
      namespacePending ||
      draft !== null ||
      (tail !== null && !keyKnown) ||
      beyond.loading ||
      undecided(text) ||
      (namespacesTruncated &&
        wanted !== null &&
        !known &&
        checked !== wantedKey),
    // Unknown kind value finished in kind=. Shows a message instead of the list. null if none.
    unknownKind,
    // Writing that may not be read as written. In the order written.
    hints,
    annotationScopes,
    table,
    filter,
    // Count before filtering. null if not filtered.
    // Time up to which table's elapsed times have been counted. null if now was not passed or not
    // read yet.
    rowsNow,
    totalCount: base && narrowed ? base.rows.length : null,
    // What is read by passing conditions to the API server instead of the list cut off at the
    // limit. null if not needed. read is the table read, null if not read yet or unreadable
    // (meanwhile, rows found from the first 5,000 items are shown).
    narrowed:
      !searchingAll && beyond.wanted
        ? {
            read: served?.read ?? null,
            error: served?.error ?? "",
            refused: served?.refused ?? false,
            loading: beyond.loading,
            wait: refreshWait(mode, AUTO_REFRESH_MS),
            refresh: beyond.refresh,
          }
        : null,
    // Whether finishing the trailing word (space or Enter) allows searching beyond the limit.
    unfinished,
    // Whether there are conditions beyond the kind and the namespaces the list was read in (already
    // narrowed by URL; not applied to kinds without namespaces). Used for whether to announce the
    // count. So as not to announce the count every time a kind is selected from the list on the
    // left in a search with only namespace= left (including the context namespace default).
    filtered:
      narrowed &&
      (wanted !== null && (wantedKey === readKey || !current.kind.namespaced)
        ? withoutExactNamespace(query)
        : query
      ).type !== "field",
    groups: found,
    // Number found.
    hitCount: found.reduce((sum, group) => sum + group.table.rows.length, 0),
    failed: [
      ...index.failed,
      ...index.tables.flatMap(({ kind, readAt }): SearchFailure[] => {
        const narrowedRead = narrowedKinds.get(kindKey(kind))
        return narrowedRead?.error
          ? [
              {
                kind: kind.label,
                reason: narrowedRead.error,
                refused: false,
                keptFrom: narrowedRead.read?.readAt ?? readAt,
              },
            ]
          : []
      }),
    ],
    // Time some kind was last read, and how long to wait until it becomes fresh automatically
    // (Infinity if not re-read automatically).
    readAt: index.readAt,
    wait: index.manual
      ? Number.POSITIVE_INFINITY
      : refreshWait(mode, SEARCH_REFRESH_MS),
    refused: index.refused,
    scope: readScope,
    manual: index.manual,
    // Kinds whose count exceeds the limit and where only the head was searched. Those read per
    // namespace are split per cut-off namespace.
    truncated: index.tables.flatMap((entry): CappedKind[] => {
      const { label } = entry.kind
      const { table: searched, cappedIn } =
        narrowedKinds.get(kindKey(entry.kind))?.read ?? entry
      return cappedIn.length > 0
        ? cappedIn.map((namespace) => ({ kind: label, namespace }))
        : searched.truncated
          ? [{ kind: label }]
          : []
    }),
    // Includes while re-reading with conditions (so as not to say nothing was found meanwhile).
    loading: index.loading || (searchingAll && beyond.loading),
    // Whether groups is a partial result of only the kinds read.
    partial,
    progress: index.progress,
    // Stops midway. Passed only while it can be stopped.
    stop: index.progress ? () => stopReading.current() : undefined,
    stopped: index.stopped,
    source,
    // Rewrites the search box text. Even if the query decides another kind, the list is not
    // switched here. The effect above switches it after typing finishes (until switched, it is
    // switching, showing the previous list unfiltered). composing is whether Japanese input is
    // composing. Text being composed does not advance filtering or kind and namespace switching.
    // The same for text read as a reference (opened from candidates; holdsSearch in
    // domain/reference.ts). pasted is whether it was a paste.
    setText: (next: string, composing = false, pasted = false) =>
      composing || holdsSearch(next, pasted, kinds)
        ? setDraft(next)
        : write(next),
    // Enter was pressed. Reads the trailing word as finished. true if the results have caught up
    // with this text and nothing more will be read.
    submit: () => {
      setSubmitted(text)
      return !unfinished && (tail === null || keyKnown)
    },
    // Returns to the default state (showing the viewed kind unfiltered).
    reset: () => write(defaultText(current.kind, kinds)),
    // A kind was selected in the list on the left. Rewrites only the kind= term and keeps other
    // conditions such as namespace=x. Terms that write the kind in another form, such as kind:pod
    // or NOT kind=Pod, are removed, and the other terms are kept. If the whole is a single OR like
    // kind=a OR kind=b, it is replaced with a search for only the selected kind (see withKind). The
    // namespace the new search text decides is passed to the list together, reading only once.
    // Re-reads the list also when the same kind is selected again. If a kind with the same kind
    // name is in another group too, writes it with the display name that refers only to the
    // selected kind (writtenKind).
    selectKind: (kind: ResourceKind) => {
      const next = rewriteKind(writtenKind(kinds, kind))
      write(next)
      current.selectKind(kind, scopeToRead(next))
    },
    // Widens to all kinds with the current conditions.
    searchAll: () => write(rewriteKind(null)),
    // Adds a column value to the current conditions.
    narrowBy: (field: string, value: string) => {
      // A trailing label:<key> not yet applied does not become a finished condition.
      write(withTerm(queryText, formatTerm(field, value)))
      // It is a value from a shown row, so reads with that namespace's URL without verifying
      // existence.
      if (field === "namespace") knowNamespace(value)
    },
    refresh: () => {
      setGeneration((existing) => existing + 1)
      if (beyond.wanted) beyond.refresh()
    },
    loadNamespaces,
    // Makes the search scope one namespace. It is a name typed by a user who cannot read the list,
    // so it is trusted and read without verifying existence. Not added to namespaces, so that
    // mistyped names do not stay in candidates.
    openNamespace: (namespace: string) => {
      setTrusted((existing) => [...existing, namespace.toLowerCase()])
      write(withOnlyNamespace(text, namespace))
      // Checks whether this connection cannot list Namespaces. If so, the caller remembers the
      // names where rows were read (readNamespaces).
      loadNamespaces()
    },
    // Searches from all kinds for resources in that namespace (all of them if namespace is null).
    // If a label is passed, only those having it.
    showNamespace: (namespace: string | null, label?: Label) => {
      const terms = [
        ...(namespace === null ? [] : [formatTerm("namespace", namespace)]),
        // A trailing space makes it read as finished.
        ...(label ? [`${formatLabel(label)} `] : []),
      ]
      openSearch(terms.join(" "), namespace === null ? [] : [namespace])
    },
    // Searches for the target of a pasted reference. The named namespace is read without verifying
    // existence.
    openSearch,
    // Recalls a saved search. Written namespaces are read without verification, but are not added
    // to this connection's candidates.
    applySearch: (next: string) => {
      setTrusted((existing) => [
        ...existing,
        ...(exactNamespaces(parseQuery(next)) ?? []),
      ])
      write(next)
    },
    namespacesUnreadable,
    readNamespaces,
  }
}
