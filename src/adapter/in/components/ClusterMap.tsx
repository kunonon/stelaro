import type * as React from "react"
import {
  Fragment,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { EntryMenu } from "@/adapter/in/components/EntryMenu"
import { Loading } from "@/adapter/in/components/Loading"
import {
  ApplicationPanel,
  MapLegend,
  MapPanel,
} from "@/adapter/in/components/MapPanel"
import { AccessIcon } from "@/adapter/in/components/map/AccessIcon"
import { KnownFailuresLine } from "@/adapter/in/components/map/KnownFailuresLine"
import {
  KNOWN_MARK,
  type KnownMarks,
  withKnownMarks,
} from "@/adapter/in/components/map/known-marks"
import { MapFilterChips } from "@/adapter/in/components/map/MapFilterChips"
import { MapNotes } from "@/adapter/in/components/map/MapNotes"
import { MapNotice } from "@/adapter/in/components/map/MapNotice"
import { MapSidePanel } from "@/adapter/in/components/map/MapSidePanel"
import { ENTER } from "@/adapter/in/components/map/map-motion"
import type {
  MapResult,
  MapRowMark,
  MapRowMarks,
} from "@/adapter/in/components/map/map-result"
import { NamespaceScope } from "@/adapter/in/components/map/NamespaceScope"
import { PoliciesResult } from "@/adapter/in/components/map/PoliciesResult"
import { RelatedControl } from "@/adapter/in/components/map/RelatedControl"
import { SharedCausesResult } from "@/adapter/in/components/map/SharedCausesResult"
import {
  ARROW_LENGTH,
  CARD_PADDING,
  edgePath,
  fitScale,
  HEADER_HEIGHT,
  headerOf,
  layoutMap,
  MAX_SCALE,
  MIN_SCALE,
  type Rect,
  ROW_HEIGHT,
} from "@/adapter/in/components/map-layout"
import { type MapTrace, traces } from "@/adapter/in/components/map-trace"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import { refreshHint } from "@/adapter/in/components/refresh-hint"
import { Button } from "@/adapter/in/ui/button"
import {
  ArrowLeftIcon,
  FitIcon,
  GitOpsIcon,
  MinusIcon,
  MoreIcon,
  PlusIcon,
  RefreshIcon,
  ShieldIcon,
  WarningIcon,
} from "@/adapter/in/ui/icons"
import { Input } from "@/adapter/in/ui/input"
import { Progress } from "@/adapter/in/ui/progress"
import { keyTargetOf } from "@/adapter/in/ui/shortcut"
import { Skeleton } from "@/adapter/in/ui/skeleton"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import { scrollFor } from "@/adapter/in/ui/zoom"
import { ZoomPane } from "@/adapter/in/ui/zoom-pane"
import {
  type ApplicationNode,
  type ArgoMark,
  applicationErrors,
} from "@/domain/argo-cd"
import {
  type AccessPair,
  accessEdges,
  accessInputs,
  accessMap,
  applicationOf,
  buildClusterMap,
  type ClusterMapData,
  type ClusterMapModel,
  cardsOf,
  contentUnread,
  type EdgeDirection,
  filterMap,
  type KeptRows,
  type LooseNode,
  type MapCard,
  type MapSelection,
  type MapStep,
  type PodNode,
  pendingParts,
  type RouteNode,
  refOf,
  subjectOf,
  type WorkloadNode,
} from "@/domain/cluster-map"
import type { CreateStart } from "@/domain/create-start"
import { errorText } from "@/domain/error-text"
import { knownProblems, withoutKnown } from "@/domain/failure-watch"
import { matchesKey } from "@/domain/keys"
import {
  hidesRows,
  type MapFilter,
  menuFilters,
  narrowedBy,
  withoutFilter,
  withoutHiding,
  withoutMenuFilters,
} from "@/domain/map-filter"
import { absentReason, locate, type MapTarget } from "@/domain/map-locate"
import { mapNodes, rowsOffNode } from "@/domain/map-node-impact"
import { relatedToApplication, relatedToWorkload } from "@/domain/map-related"
import { sharedCauses } from "@/domain/map-shared-causes"
import { type Access, accessLabel } from "@/domain/network-policy"
import { plural } from "@/domain/plural"
import { notAllowedNote, singleNamespaceHint } from "@/domain/read-note"
import type { ResourceRef } from "@/domain/resource"
import { sentence } from "@/domain/sentence"
import { oneZoneWorkloads, type ZoneState, zoneBlock } from "@/domain/zones"

interface ClusterMapProps {
  // Source of the map. null if not read yet. During the first load, the map as far as the stages
  // that have arrived (with pending).
  data: ClusterMapData | null
  loading: boolean
  // Per-kind progress until the first read finishes. null if nothing has arrived yet.
  progress: MapStep[] | null
  // Whether it is reading. Includes background refreshes.
  reading: boolean
  error: string
  // Kinds rejected for lack of permission when nothing could be read. Narrowing the scope may make
  // them readable.
  refused: readonly string[]
  // Opens the identity of this connection (Connection Details) from under the rejection reason.
  onShowIdentity?: () => void
  // When the map is stale, the time since it was last read ("4 min old") and the time it was last
  // read ("14:03:12").
  age?: string
  lastRead?: string
  onRefresh: () => void
  // Scope to read. null is all. Changing it resets the selection and zoom.
  scope: string | null
  onScopeChange: (scope: string | null) => void
  // Namespaces to suggest for the scope, and the namespace written in the context (null if none).
  namespaces: readonly string[]
  contextNamespace: string | null
  // The scope selector was opened. Read the candidates.
  onScopeOpen: () => void
  filter: MapFilter
  onFilterChange: (filter: MapFilter) => void
  // Items of the Filter menu and the "more" menu. While there are none, the button is not shown
  // either.
  filterEntries?: MenuEntry[]
  moreEntries?: MenuEntry[]
  // Result of an examination of the whole map. Shown in the right panel.
  result?: MapResult | null
  onResultClose?: () => void
  // Marks added to workload rows.
  rowMarks?: MapRowMarks
  // Marks of known failures. ids are workloadId.
  known?: KnownMarks
  // Width of the right panel. null if the user has not changed it.
  panelWidth: number | null
  onPanelWidthChange: (width: number) => void
  // Opens that resource in the detail pane.
  onOpen: (target: ResourceRef) => void
  // Bar that confirms an external link, and the reason, shown under the heading.
  banner?: React.ReactNode
  // Opens a URL from the values in the Application panel after confirmation.
  onOpenUrl?: (url: string) => void
  onCopy?: (text: string) => Promise<void>
  onOpenArgoCd?: (application: ApplicationNode) => void
  readingArgoCd?: boolean
  // The Application panel was removed.
  onLeaveApplication?: () => void
  // Opens policy drafts in the add-resource pane.
  onDraft?: (start: CreateStart) => void
  // Searches all kinds in the list for the resources in that namespace.
  onShowNamespace: (namespace: string) => void
  // What has been asked to be brought into view. Each time the request changes, select it or
  // highlight the row just once.
  target?: MapTarget | null
  // Whether all namespaces are likely to be readable. false if it is known to be rejected.
  canShowAll?: boolean
  // Zones of the Nodes. Used to filter to those concentrated in one zone. null if not read.
  zones?: ZoneState | null
  // Whether the map is visible (the tab is selected and it has not moved to the list). While
  // hidden, keys do not zoom in or out.
  active?: boolean
}

// Results made only from the data in the map. id is the number of times opened, and changes on
// reopening.
type OwnResult = { id: number } & (
  | { kind: "causes" }
  | { kind: "policies"; namespace: string }
)
// Default onResultClose. If it changed on every render, the cards would be re-rendered.
const NOTHING = () => {}
// Outline of a row highlighted because it cannot be selected. Thicker than the outline of a
// selected row (1px).
const MARKED =
  "rounded-md data-[marked=true]:ring-2 data-[marked=true]:ring-inset data-[marked=true]:ring-ring"
// Dimmed row. While a button inside has focus, restore it so that the outline is visible.
const DIMMED =
  "data-[dimmed=true]:opacity-45 data-[dimmed=true]:has-focus-visible:opacity-100"
// Button of a Service or Ingress with a note.
const NOTED_ROW =
  "h-5 justify-start gap-1 px-1 font-normal data-[warning=true]:text-warning"
const NO_ROWS: ReadonlySet<string> = new Set()
const NO_KNOWN: KnownMarks = {
  ids: NO_ROWS,
  mark: () => {},
  unmark: () => {},
}

// Number of Pod dots in one line. Beyond that, only the count is shown (failing Pods come first, so
// they are not hidden).
const MAX_DOTS = 8
// Pod dots on a row with an HPA range or DNS warning attached. Rows with many replicas tend to have
// an HPA, so fewer dots leave room for the name (the remaining Pods are listed in the right panel).
const SCALED_DOTS = 3

// Placeholder cards shown while nothing has arrived yet. The numbers are the row count of each
// card.
const PLACEHOLDER_CARDS = [3, 2, 4, 1, 3, 2].map((rows, card) => ({
  id: `placeholder-${card}`,
  rows: Array.from({ length: rows }, (_, row) => `placeholder-${card}-${row}`),
}))
// Number of rows shown on a card whose namespace has arrived but whose workloads have not.
const SKELETON_ROWS = 2
// Name widths of skeleton rows. Varied per row so that they look like a list of names.
const SKELETON_NAME_WIDTHS = ["w-32", "w-24", "w-40", "w-28"]
// Time from finishing reading until card movement and row appearance stop being animated
// (milliseconds). Waits for the last stage's animation (300 ms) to finish.
const SETTLE_MS = 1000
// Moves cards that grew as rows arrived during loading to the newly chosen layout.
const CARD_MOTION =
  "group-data-[moving=true]/map:motion-safe:transition-[left,top,height] group-data-[moving=true]/map:motion-safe:duration-300 group-data-[moving=true]/map:motion-safe:ease-out"
// Short form of the kind. Shown at the left of a row.
const KIND_LABELS: Record<string, string> = {
  Deployment: "deploy",
  StatefulSet: "sts",
  DaemonSet: "ds",
  ReplicaSet: "rs",
  CronJob: "cron",
  Job: "job",
  Pod: "pod",
}

const LOOSE_LABELS: Record<LooseNode["kind"], string> = {
  Service: "svc",
  Ingress: "ing",
  NetworkPolicy: "netpol",
  HTTPRoute: "route",
  GRPCRoute: "grpc",
}

// Whether focus looks as it does for keyboard operation (:focus-visible). matches throws on engines
// that do not know :focus-visible, in which case treat it as the mouse.
function focusVisible(element: Element | null): boolean {
  try {
    return element?.matches(":focus-visible") ?? false
  } catch {
    return false
  }
}

// Whether the element that had focus was removed or hidden.
function focusLost(): boolean {
  const focused = document.activeElement
  return (
    focused === null ||
    focused === document.body ||
    focused.closest("[hidden]") !== null
  )
}

const BY_APPLICATION_HINT =
  "Group the resources managed by Argo CD by application"

// Map of the cluster. Namespaces are cards, workloads are rows, and Pods are dots. Selecting a
// namespace, workload, or Pod shows on every other row the reachability derived from
// NetworkPolicies.
export function ClusterMap({
  data,
  loading,
  progress,
  reading,
  error,
  refused,
  onShowIdentity,
  age,
  lastRead,
  onRefresh,
  scope,
  onScopeChange,
  namespaces,
  contextNamespace,
  onScopeOpen,
  filter: wanted,
  onFilterChange,
  filterEntries = [],
  moreEntries = [],
  result = null,
  onResultClose = NOTHING,
  rowMarks,
  known = NO_KNOWN,
  panelWidth,
  onPanelWidthChange,
  onOpen,
  onDraft,
  banner,
  onOpenUrl,
  onCopy,
  onOpenArgoCd,
  readingArgoCd,
  onLeaveApplication,
  onShowNamespace,
  target = null,
  canShowAll = true,
  zones = null,
  active = true,
}: ClusterMapProps) {
  const model = useMemo(() => (data ? buildClusterMap(data) : null), [data])
  // Parts not yet known in a partial map that arrives stage by stage. All false on a fully read
  // map.
  const parts = useMemo(() => (data ? pendingParts(data) : null), [data])
  // First load with nothing arrived yet. Show placeholder card skeletons (also during the re-read
  // after the first load failed).
  const placeholder = !data && (loading || reading)
  // Whether the map is still being built. A partial map cannot be operated and shows no
  // reachability, warnings, or summary.
  const building = placeholder || (parts?.loading ?? false)
  // Animate card movement and row appearance only during the first load and right after it
  // finishes, so that showing a map hidden after loading again (switching between tabs or the list)
  // does not replay the appearance animation.
  const [moving, setMoving] = useState(building)
  useEffect(() => {
    if (building) {
      setMoving(true)
      return
    }
    const timer = setTimeout(() => setMoving(false), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [building])
  // Update the input field immediately and defer the map filtering and re-rendering (typing does
  // not stall even on a large map).
  const filter = useDeferredValue(wanted)
  // Zoom. fit is the zoom at which the whole map (or its width, if there is one card) fits on
  // screen.
  const [zoom, setZoom] = useState<number | "fit">("fit")
  const [selection, setSelection] = useState<MapSelection | null>(null)
  // What has been asked to be shown. Kept until something else is selected, and selected if it
  // appears on a re-read.
  const [asked, setAsked] = useState<MapTarget | null>(null)
  // Notice that the filter was removed automatically. Empty if none.
  const [notice, setNotice] = useState("")
  // The user selected something or deselected.
  const select = useCallback((next: MapSelection | null) => {
    setAsked(null)
    setNotice("")
    setSelection(next)
  }, [])
  // Whether to arrange by Argo CD Application.
  const [byApplication, setByApplication] = useState(false)
  const [viewport, setViewport] = useState({ width: 1200, height: 700 })
  // What they share, or the NetworkPolicy list. null if closed. The content is rebuilt each time
  // from the map at that moment.
  const [opened, setOpened] = useState<OwnResult | null>(null)
  const openedCount = useRef(0)
  // Close when another result arrives.
  const [givenResult, setGivenResult] = useState(result?.id)
  if (givenResult !== result?.id) {
    setGivenResult(result?.id)
    if (result) setOpened(null)
  }
  const shownPanel: MapResult | null =
    opened === null || !model
      ? result
      : opened.kind === "policies"
        ? {
            id: `policies-${opened.id}`,
            title: `Policies in ${opened.namespace}`,
            content: (select) => (
              <PoliciesResult
                model={model}
                namespace={opened.namespace}
                onSelect={select}
                onOpen={onOpen}
              />
            ),
          }
        : {
            id: `shared-causes-${opened.id}`,
            title: "Shared causes",
            content: () => (
              <SharedCausesResult
                found={sharedCauses(model)}
                notes={causeNotes(data, model)}
                onNarrow={({ by, value }) =>
                  onFilterChange(narrowedBy(wanted, by, value))
                }
              />
            ),
          }
  // Changing the scope makes it a different map, so clear the selection and return to the zoom that
  // fits everything.
  const [shownScope, setShownScope] = useState(scope)
  if (shownScope !== scope) {
    setShownScope(scope)
    setSelection(null)
    // If it comes into scope, select it later. If it does not, stop asking.
    if (asked && scope !== null && scope !== asked.namespace) setAsked(null)
    setOpened(null)
    setZoom("fit")
  }
  // When a new result arrives, clear the selection and show it. With the selection kept, the result
  // hides behind it and its arrival goes unnoticed.
  const [shownResult, setShownResult] = useState(shownPanel?.id)
  if (shownResult !== shownPanel?.id) {
    setShownResult(shownPanel?.id)
    if (shownPanel) select(null)
  }
  const [seenTarget, setSeenTarget] = useState<MapTarget | null>(null)
  if (target !== seenTarget) {
    setSeenTarget(target)
    setAsked(target)
    setSelection(null)
    setNotice("")
  }
  // What was requested is outside the scope being read. Do not change the scope silently; ask.
  const outOfScope =
    asked !== null && scope !== null && asked.namespace !== scope
  // How the requested item appears on the current map. Do not decide on a partial map; wait until
  // reading finishes.
  const located = useMemo(
    () =>
      asked && !outOfScope && data && model && !building
        ? locate(data, model, asked)
        : null,
    [asked, outOfScope, data, model, building],
  )
  if (
    located?.type === "select" &&
    !isSameSelection(located.selection, selection)
  )
    setSelection(located.selection)
  // It could be selected on the old map, but after a re-read it can only be highlighted. Do not
  // keep what was selected before.
  if (located?.type === "mark" && selection !== null) setSelection(null)
  // Row highlighted because it cannot be selected.
  const marked = useMemo(
    () => (located?.type === "mark" ? new Set(located.rows) : NO_ROWS),
    [located],
  )
  const [scopeOpen, setScopeOpen] = useState(false)
  const openScope = (open: boolean) => {
    if (open) onScopeOpen()
    setScopeOpen(open)
  }
  const scopeButton = useRef<HTMLButtonElement>(null)
  // The button that changes the scope disappears with the notice when pressed. Move focus to the
  // heading button, which is always there.
  const changeScope = (next: string | null) => {
    onScopeChange(next)
    scopeButton.current?.focus()
  }
  const markerId = useId()
  const byApplicationHintId = useId()
  const hasApplications = (model?.argoCd?.applications.length ?? 0) > 0

  const rowsPending = parts?.rows ?? false
  // Source for keeping only related peers. Held separately from the selection (something else can
  // be selected while keeping it).
  const relatedTo = filter.related?.selection ?? null
  const relatedSubject = useMemo(
    () => (model ? subjectOf(model, relatedTo) : null),
    [model, relatedTo],
  )
  const relatedInputs = useMemo(
    () =>
      model && relatedSubject ? accessInputs(model, relatedSubject) : model,
    [model, relatedSubject],
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: the workload result depends only on relatedInputs (same as access below). For an Application, decide again every time the map changes
  const related = useMemo(() => {
    if (!model || !relatedTo) return null
    if (relatedSubject) return relatedToWorkload(model, relatedSubject)
    const app =
      relatedTo.type === "application"
        ? applicationOf(model, relatedTo.key)
        : null
    return app && relatedToApplication(model, app)
  }, [relatedTo, relatedInputs])
  const zoned = useMemo(
    () =>
      filter.oneZone && model && zones?.kind === "read"
        ? oneZoneWorkloads(
            zones.zones,
            model.namespaces.flatMap(({ workloads }) => workloads),
          )
        : null,
    [filter.oneZone, model, zones],
  )
  // Rows kept by conditions other than the name. Conditions that cannot be decided yet do not
  // filter.
  const keeps = useMemo(
    (): KeptRows[] => [
      ...(related ? [related.rows] : []),
      ...(zoned
        ? [{ workloads: zoned.keys, loose: NO_ROWS, applications: NO_ROWS }]
        : []),
    ],
    [related, zoned],
  )
  // Remove conditions that can no longer filter and give the reason. If left, the map becomes
  // empty, or it looks filtered when it is not.
  const zonesBlocked = zoneBlock(zones)
  const dropped =
    !model || building
      ? null
      : wanted.oneZone && zonesBlocked !== null
        ? {
            id: "oneZone" as const,
            text: `Turned off "Only in one zone". ${sentence(zonesBlocked)}.`,
          }
        : wanted.related && wanted.related === filter.related && !related
          ? {
              id: "related" as const,
              text:
                relatedSubject === null
                  ? `${wanted.related.name} is no longer on the map, so everything is shown again.`
                  : `Showing everything again: what is related to ${wanted.related.name} can't be determined, because ${unreadPolicies(model)}.`,
            }
          : null
  useLayoutEffect(() => {
    if (!dropped) return
    onFilterChange(withoutFilter(wanted, dropped.id))
    setNotice(dropped.text)
  })
  // Known failures. In Problems only, collapsed into one line.
  const knownRows = useMemo(
    () => (model && !building ? knownProblems(model, known.ids) : []),
    [model, building, known.ids],
  )
  const [knownShown, setKnownShown] = useState(false)
  const foldKnown = filter.problemsOnly && !knownShown && knownRows.length > 0
  const marks = useMemo(
    () => withKnownMarks(rowMarks, knownRows),
    [rowMarks, knownRows],
  )
  // Do not filter while rows have not arrived. A namespace without rows is dropped by the filter,
  // so all cards would disappear. Keep the typed text and apply it when the rows arrive.
  const visible = useMemo(
    () =>
      model
        ? rowsPending
          ? model.namespaces
          : filterMap(
              foldKnown
                ? withoutKnown(model.namespaces, known.ids)
                : model.namespaces,
              filter,
              keeps,
            )
        : [],
    [model, rowsPending, filter, keeps, foldKnown, known.ids],
  )
  const cards = useMemo(
    () => cardsOf(visible, byApplication && hasApplications, model?.namespaces),
    [visible, byApplication, hasApplications, model],
  )
  // Rows without a Pod on the Node whose stop impact is being viewed. If no Pod of that Node is
  // anywhere on the map, do not dim.
  const { impactNode } = filter
  const offNode = useMemo(() => {
    if (!impactNode || !model || !mapNodes(model).includes(impactNode))
      return null
    return {
      node: impactNode,
      rows: new Set(cards.flatMap(({ rows }) => rowsOffNode(rows, impactNode))),
    }
  }, [cards, impactNode, model])
  const layoutCards = useMemo(
    () =>
      placeholder
        ? PLACEHOLDER_CARDS
        : cards.map((card) => ({
            id: card.id,
            // If the workloads have not arrived yet, use the height of the skeleton rows.
            rows: rowsPending
              ? Array.from(
                  { length: SKELETON_ROWS },
                  (_, row) => `${card.id}/skeleton-${row}`,
                )
              : card.rows.map((row) => row.key),
          })),
    [cards, placeholder, rowsPending],
  )
  // The layout is determined by the content alone. Zoom and screen size do not change it.
  const layout = useMemo(() => layoutMap(layoutCards), [layoutCards])
  // A map with one card becomes a single tall column. Fitting the height would make it unreadable,
  // so fit only the width and scroll vertically.
  const fitted =
    layoutCards.length === 1
      ? { ...viewport, height: Number.POSITIVE_INFINITY }
      : viewport
  const scale = zoom === "fit" ? fitScale(layout, fitted) : zoom
  const currentScale = useRef(scale)
  currentScale.current = scale

  // The selection stays alive only while its target remains on the current map (Pod names change
  // every time they are recreated).
  const subject = useMemo(
    () => (model ? subjectOf(model, selection) : null),
    [model, selection],
  )
  // Selected Argo CD Application. Show what it manages and dim the rest.
  const application = useMemo(
    () =>
      model && selection?.type === "application"
        ? applicationOf(model, selection.key)
        : null,
    [model, selection],
  )
  const activeSelection = subject?.selection ?? (application ? selection : null)
  const inputs = useMemo(
    () => (model && subject ? accessInputs(model, subject) : null),
    [model, subject],
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: the result depends only on inputs. Do not recompute when a re-read changes only the Pod status text
  const access = useMemo(
    () => (model && subject ? accessMap(model, subject) : null),
    [inputs],
  )
  // Decide including rows hidden by the filter (so that an arrow to the whole namespace is not
  // drawn while hidden rows are unreachable). Arrows to hidden rows are dropped at render time.
  const edges = useMemo(
    () =>
      model && subject && access
        ? accessEdges(
            model.namespaces,
            access,
            subject,
            byApplication && hasApplications,
          )
        : [],
    [model, access, subject, byApplication, hasApplications],
  )
  // What is hovered (a row, a namespace card heading, a peer in the right panel). Arrows to it are
  // drawn emphasized.
  const [trace, onTrace] = useState<MapTrace | null>(null)
  // If a hovered row or panel item disappears through reselection or filtering, no leave
  // notification arrives. When the selection or arrangement changes, forget what is hovered (so
  // that a hidden row reappearing is not emphasized with no mouse on it).
  const view = { selection, filter, byApplication }
  const [traceView, setTraceView] = useState(view)
  if (
    traceView.selection !== selection ||
    traceView.filter !== filter ||
    traceView.byApplication !== byApplication
  ) {
    setTraceView(view)
    onTrace(null)
  }
  // Looks up, from a row key, the namespace card that the row is on (when a heading is hovered,
  // arrows to the rows of that card are emphasized). Rows moved to an Application card when
  // arranging by Application are not on a namespace card, so they cannot be looked up.
  const namespaceOf = useMemo(() => {
    const owners = new Map<string, string>()
    for (const card of cards)
      for (const row of card.rows)
        if (card.namespace && row.type === "workload")
          owners.set(row.workload.key, card.namespace.name)
    return (key: string) => owners.get(key)
  }, [cards])
  // Arrows to draw and the position of their targets. Arrows to rows hidden by the filter are
  // dropped.
  const drawn = edges.flatMap((edge) => {
    const target =
      edge.target.type === "workload"
        ? layout.rows.get(edge.target.key)
        : cardHeader(layout.cards.get(edge.target.name))
    const key = `${edge.direction}/${
      edge.target.type === "workload"
        ? edge.target.key
        : `ns/${edge.target.name}`
    }`
    return target ? [{ edge, target, key }] : []
  })
  // Choose the arrows to emphasize from those drawn (so that hovering a hidden row does not dim all
  // drawn arrows).
  const tracedEdges =
    trace === null
      ? null
      : new Set(
          drawn
            .map(({ edge }) => edge)
            .filter((edge) => traces(edge, trace, namespaceOf)),
        )
  // If there is no arrow to the hovered item (such as when hovering the selected thing itself), dim
  // nothing.
  const tracing = tracedEdges !== null && tracedEdges.size > 0

  // The whole map (including the heading and notices).
  const frame = useRef<HTMLElement>(null)
  // Frame holding the map and the right panel. Used to find where to move focus.
  const area = useRef<HTMLDivElement>(null)
  // Whether it was selected with a button in the right panel. The panel is recreated on every
  // reselection, so focus is lost along with the pressed button.
  const selectedInPanel = useRef(false)
  const selectInPanel = (next: MapSelection) => {
    selectedInPanel.current =
      area.current?.querySelector("aside")?.contains(document.activeElement) ??
      false
    select(next)
  }
  // Moves from a result line in the right panel to that target on the map.
  const showOnMap = (next: MapTarget) => {
    selectedInPanel.current =
      area.current?.querySelector("aside")?.contains(document.activeElement) ??
      false
    select(null)
    setAsked({ ...next })
  }
  // After reselecting and re-rendering, move to the new panel heading only when focus was lost. If
  // it was not recreated (such as pressing the same Pod again), leave it on the pressed button.
  // Proceeding from a result line hides the pressed button without removing it. The browser drops
  // focus later, so treat being hidden as lost too.
  useLayoutEffect(() => {
    if (!selectedInPanel.current) return
    selectedInPanel.current = false
    if (focusLost()) {
      area.current?.querySelector<HTMLElement>("aside h3")?.focus()
    }
  })
  // Clearing the selection swaps the panel to the legend, and the pressed × disappears. Only when
  // pressed by keyboard (the panel's focus is :focus-visible), return to the map button selected
  // before. If it cannot be found because it is hidden by the filter, is a Pod without a dot, and
  // so on, return to the map itself. Do not move when pressed with the mouse. Moving would scroll
  // the map to the selected row, so to a mouse user the map appears to move on its own. Whether
  // focus lands on the pressed button differs by engine (macOS WebKit does not focus it with the
  // mouse, while Chromium (WebView2) does), but distinguishing by :focus-visible behaves the same
  // on every engine. The same applies to the × of a result. There is no selected row, so return to
  // the map itself.
  const clearSelection = () => {
    const focused = document.activeElement
    if (
      area.current?.querySelector("aside")?.contains(focused) &&
      focusVisible(focused)
    ) {
      const canvas = area.current.querySelector<HTMLElement>(
        '[data-slot="zoom-pane"]',
      )
      ;(
        canvas?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? canvas
      )?.focus()
    }
    select(null)
    // × also closes the result kept behind. Returning to just the result is the Back button.
    setOpened(null)
    onResultClose()
  }
  const showPolicies = useCallback(
    (namespace: string) => {
      onResultClose()
      openedCount.current += 1
      // Opening with a button inside the target description removes the pressed button. Move the
      // lost focus to the result heading.
      selectedInPanel.current =
        area.current
          ?.querySelector("aside")
          ?.contains(document.activeElement) ?? false
      setOpened({ kind: "policies", id: openedCount.current, namespace })
      select(null)
    },
    [onResultClose, select],
  )
  // Return from the target to the result. The pressed button disappears, so move the lost focus to
  // the result heading.
  const backToResult = () => {
    selectedInPanel.current = true
    select(null)
  }
  // Whether the focus inside the right panel was operated by keyboard (:focus-visible). If the
  // selected item disappears on a re-read, focus is lost along with the panel, so remember it
  // before it disappears.
  const panelKeyboardFocus = useRef(false)
  const onAreaFocus = (event: React.FocusEvent) => {
    panelKeyboardFocus.current =
      (area.current?.querySelector("aside")?.contains(event.target) ?? false) &&
      focusVisible(event.target)
  }
  // Forget it when moving outside the panel. When there is no destination (relatedTarget is null),
  // the focused button may have disappeared or the user may only have left the window, so keep
  // remembering.
  const onAreaBlur = (event: React.FocusEvent) => {
    const next = event.relatedTarget
    if (next && !area.current?.querySelector("aside")?.contains(next)) {
      panelKeyboardFocus.current = false
    }
  }
  // When pressed with mouse or touch, forget, wherever the press is. Pressing a spot that takes no
  // focus (panel text, margins of other components) produces a blur with no destination, which the
  // check above cannot forget. On returning to the keyboard, onAreaFocus remembers again. Received
  // in capture so that it runs before focus moves.
  useEffect(() => {
    const forget = () => {
      panelKeyboardFocus.current = false
    }
    document.addEventListener("pointerdown", forget, true)
    return () => document.removeEventListener("pointerdown", forget, true)
  }, [])
  // When a new result arrives, the target description is removed, and focus that was operated by
  // keyboard is lost, move it to the result heading.
  useLayoutEffect(() => {
    if (shownResult === undefined || !active) return
    if (panelKeyboardFocus.current && focusLost())
      area.current?.querySelector<HTMLElement>("aside h3")?.focus()
  }, [shownResult, active])
  // Whether the right panel is showing the selection. When the selected item disappears from the
  // current map, the selection remains but the panel changes to the legend.
  const panelShown = subject !== null || application !== null
  const panelWasShown = useRef(panelShown)
  // When the selected item disappears, the panel changes to the legend, and focus is lost, return
  // to the map itself if it was operated by keyboard. The row of the vanished item no longer
  // exists, so do not return to a row. Do not move if operated by mouse. Do not move to the map of
  // a hidden tab.
  useLayoutEffect(() => {
    const was = panelWasShown.current
    panelWasShown.current = panelShown
    if (!was || panelShown || selection === null) return
    const keyboard = panelKeyboardFocus.current
    panelKeyboardFocus.current = false
    if (keyboard && focusLost() && active) {
      area.current
        ?.querySelector<HTMLElement>('[data-slot="zoom-pane"]')
        ?.focus()
    }
  }, [panelShown, selection, active])

  const zoomBy = (step: number) => setZoom(stepZoom(scale, step))

  // Zoom with keys. Has no effect inside dialogs (the detail pane and so on) or on a hidden tab.
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      const command = zoomKey(event)
      if (!command) return
      const where = keyTargetOf(event)
      if (where === "dialog") return
      // While a pane covers the map, do not move the map behind, even if focus is outside the pane
      // (the status bar and so on).
      if (area.current?.closest('[aria-hidden="true"], [inert]')) return
      // Shift + 1 also types a character, so it has no effect in input fields.
      if (command === "fit" && where === "field") return
      event.preventDefault()
      setZoom(
        command === "fit"
          ? "fit"
          : command === "reset"
            ? 1
            : stepZoom(currentScale.current, command === "in" ? 0.1 : -0.1),
      )
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [active])

  // Changing the zoom does not re-render the cards (only the arrows and outlines are redrawn, so
  // zooming is smooth even on a large map).
  const cardViews = useMemo(
    () =>
      cards.map((card) => {
        const rect = layout.cards.get(card.id)
        if (!rect) return null
        return (
          <MapCardView
            key={card.id}
            card={card}
            rect={rect}
            pending={parts?.loading ? parts : null}
            selection={activeSelection}
            access={access}
            focus={application?.key ?? null}
            offNode={offNode}
            marked={marked}
            onSelect={select}
            onOpen={onOpen}
            onTrace={onTrace}
            onShowPolicies={showPolicies}
            marks={marks}
          />
        )
      }),
    [
      cards,
      layout,
      parts,
      activeSelection,
      access,
      application,
      onOpen,
      showPolicies,
      marks,
      offNode,
      marked,
      select,
    ],
  )

  // Origin of the arrows. Not drawn if the target is hidden by the filter.
  const origin: Rect | undefined = !subject
    ? undefined
    : subject.workload
      ? layout.rows.get(subject.workload.key)
      : cardHeader(layout.cards.get(subject.namespace))

  const canvasOf = () =>
    area.current?.querySelector<HTMLElement>('[data-slot="zoom-pane"]') ?? null
  // Zoom and position seen before keeping only related peers. Used when restoring.
  const place = useRef<{
    scope: string | null
    zoom: number | "fit"
    left: number
    top: number
  } | null>(null)
  const relatedOn =
    wanted.related !== undefined &&
    activeSelection !== null &&
    isSameSelection(wanted.related.selection, activeSelection)
  const changeRelated = (on: boolean) => {
    if (!on) {
      onFilterChange(withoutFilter(wanted, "related"))
      return
    }
    const canvas = canvasOf()
    // Even when narrowing again with something else while kept, the place to return to stays the
    // original map.
    if (canvas && !wanted.related)
      place.current = {
        scope,
        zoom,
        left: canvas.scrollLeft,
        top: canvas.scrollTop,
      }
    if (!activeSelection) return
    setZoom("fit")
    onFilterChange({
      ...wanted,
      related: {
        selection: activeSelection,
        name: subject?.name ?? application?.name ?? "",
      },
    })
  }
  const relatable =
    activeSelection?.type === "workload" ||
    activeSelection?.type === "application"
  const relatedBlocked =
    model && activeSelection?.type === "workload" && model.policy === null
      ? `Can't be determined, because ${unreadPolicies(model)}`
      : null
  const relatedControl = relatable && (
    <RelatedControl
      on={relatedOn}
      blocked={relatedBlocked}
      notes={(relatedOn && related?.notes) || []}
      onChange={changeRelated}
    />
  )
  // Only this component knows the selection, so the Filter menu item is added here too.
  const relatedEntry: MenuEntry = {
    id: "related",
    label: "Only related to selection",
    disabled: relatable
      ? relatedBlocked
      : "Select a workload or an application first",
    select: () => changeRelated(true),
  }
  // Once the filter is removed and all rows are drawn, restore the remembered zoom, and restore the
  // position after drawing at that zoom. If the scope has changed it is a different map, so do not
  // restore.
  const wasRelated = useRef(false)
  const restoring = useRef<typeof place.current>(null)
  useLayoutEffect(() => {
    const was = wasRelated.current
    wasRelated.current = filter.related !== undefined
    if (was && !wasRelated.current) {
      restoring.current = place.current?.scope === scope ? place.current : null
      place.current = null
      if (restoring.current) setZoom(restoring.current.zoom)
    }
    const to = restoring.current
    const canvas = canvasOf()
    if (!to || !canvas || zoom !== to.zoom) return
    restoring.current = null
    canvas.scrollLeft = to.left
    canvas.scrollTop = to.top
  })

  // Location on the map of what was requested.
  const spot: Rect | undefined =
    located?.type === "mark"
      ? located.rows
          .map((key) => layout.rows.get(key))
          .find((rect) => rect !== undefined)
      : application
        ? (cardHeader(layout.cards.get(application.key)) ??
          layout.rows.get(application.key))
        : origin
  // Where focus is parked after the button asking about the scope is pressed. If it is still there,
  // it may be moved after showing.
  const lent = useRef<Element | null>(null)
  // The pressed button disappears with the whole detail pane. Move after the pane has finished
  // restoring focus. If the user moved elsewhere (search, another tab) while the map was being
  // read, do not steal focus.
  const focusSoon = (selector: string) =>
    setTimeout(() => {
      const focused = document.activeElement
      if (
        focusLost() ||
        focused?.closest('[role="dialog"]') ||
        (lent.current !== null && focused === lent.current)
      )
        frame.current
          ?.querySelector<HTMLElement>(selector)
          ?.focus({ preventScroll: true })
      lent.current = null
    })
  // Bring what was requested into view. If it is hidden by the filter, remove the filter first. The
  // map keeps the previously read data even while hidden. Show with that first, and when the
  // re-read after the request arrives, show again because the layout and the target may have
  // changed. If the user moved the map in between, do not show again.
  const reveal = useRef({
    asked: null as MapTarget | null,
    // Map at the time of showing.
    shown: null as ClusterMapData | null,
    // Whether the re-read after the request has started.
    read: false,
    touched: false,
    done: false,
  })
  const touch = () => {
    reveal.current.touched = true
  }
  // Target for which the re-read after the request has finished. Later background re-reads do not
  // clear the notice that it is not on the map.
  const [answered, setAnswered] = useState<MapTarget | null>(null)
  // Some of the rows to highlight are hidden by the filter.
  const partlyHidden =
    located?.type === "mark" &&
    located.rows.some((key) => !layout.rows.has(key))
  // What was requested is not there even after reading the map.
  const absent =
    asked !== null &&
    !outOfScope &&
    data !== null &&
    !data.missing &&
    !building &&
    (!reading || answered === asked) &&
    !located
  // The target asked about for scope, and the target reported as not on the map.
  const questioned = useRef<MapTarget | null>(null)
  const reported = useRef<MapTarget | null>(null)
  useLayoutEffect(() => {
    if (!asked || !active) return
    if (reveal.current.asked !== asked)
      reveal.current = {
        asked,
        shown: null,
        read: false,
        touched: false,
        done: false,
      }
    const state = reveal.current
    if (reading) state.read = true
    const settled = state.read && !reading
    if (settled && answered !== asked) setAnswered(asked)
    // A notice based on the old map from before the re-read started is no longer shown.
    if (reading && answered !== asked) reported.current = null
    if (state.done) return
    if (outOfScope) {
      if (questioned.current === asked) return
      questioned.current = asked
      focusSoon('[data-slot="map-notice"] button')
      return
    }
    if (absent && reported.current !== asked) {
      reported.current = asked
      focusSoon('[data-slot="map-notice"] button')
    }
    if (!located) return
    if (state.shown && (state.shown === data || state.touched)) {
      state.done = settled || state.touched
      return
    }
    // The filter takes effect with a delay, so wait until the rows after removing it are laid out.
    if (!spot || (partlyHidden && (hidesRows(wanted) || filter !== wanted))) {
      if (hidesRows(wanted)) {
        // Do not return to the original position; move to what was requested.
        place.current = null
        onFilterChange(withoutHiding(wanted))
      }
      return
    }
    state.shown = data
    state.done = settled
    restoring.current = null
    const canvas = canvasOf()
    if (canvas) {
      const { left, top } = scrollFor(
        {
          x: spot.x + spot.width / 2,
          y: spot.y + spot.height / 2,
          left: canvas.clientWidth / 2,
          top: canvas.clientHeight / 2,
        },
        scale,
      )
      canvas.scrollLeft = left
      canvas.scrollTop = top
    }
    focusSoon(
      located.type === "mark" ? '[data-marked="true"] button' : "aside h3",
    )
  })
  // Button of the bar that asks about the scope. The whole bar disappears when pressed, so park
  // focus on the scope button.
  const answerScope = (next: string | null) => {
    lent.current = scopeButton.current
    changeScope(next)
  }

  // Dismisses a notice. The pressed button disappears with the whole bar, so if it has focus, first
  // move it to the map or the scope button.
  const dismiss = (close: () => void) => {
    if (document.activeElement?.closest('[data-slot="map-notice"]'))
      (canvasOf() ?? scopeButton.current)?.focus({ preventScroll: true })
    close()
  }

  // Notices about what was requested and about the filter. They can appear from pressing a row in
  // the right panel, so show them only above the map so as not to move the panel.
  const canvasShown = !data?.missing && (model !== null || placeholder)
  const notices = (
    <>
      {asked && outOfScope && (
        <MapNotice
          onDismiss={() => dismiss(() => setAsked(null))}
          actions={(describedBy) => (
            <>
              <Button
                variant="outline"
                size="sm"
                aria-describedby={describedBy}
                onClick={() => answerScope(asked.namespace)}
              >
                Show {asked.namespace}
              </Button>
              {canShowAll && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-describedby={describedBy}
                  onClick={() => answerScope(null)}
                >
                  Show all namespaces
                </Button>
              )}
            </>
          )}
        >
          {asked.kind} {asked.name} is in namespace {asked.namespace}, but the
          map shows only namespace {scope}.
        </MapNotice>
      )}
      {asked && data && absent && (
        <MapNotice onDismiss={() => dismiss(() => select(null))}>
          {asked.kind} {asked.name} is not on this map.{" "}
          {absentReason(data, asked)}
        </MapNotice>
      )}
      {asked && located?.type === "mark" && (
        <MapNotice onDismiss={() => dismiss(() => select(null))}>
          {asked.kind} {asked.name}{" "}
          {located.workloads > 0
            ? `leads to ${plural(located.workloads, "workload")}, so none of them is selected.`
            : asked.kind === "NetworkPolicy"
              ? "selects no workload on this map."
              : "does not lead to a workload on this map."}{" "}
          {located.rows.length > 1 ? "Its rows are" : "Its row is"} outlined.
        </MapNotice>
      )}
      {notice && (
        <MapNotice onDismiss={() => dismiss(() => setNotice(""))}>
          {notice}
        </MapNotice>
      )}
    </>
  )

  return (
    <section
      ref={frame}
      aria-label="Cluster Map"
      onWheelCapture={touch}
      onPointerDownCapture={touch}
      onKeyDownCapture={touch}
      data-moving={moving}
      className="group/map @container flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {/* Fit on one line. At the minimum window width, make the title, which is also in the left
          list, screen reader only, make By application icon only, and shrink the name field, the
          scope name, and the loading progress. Wrap only at widths where it still does not fit
          (when the overall zoom is above 125%). */}
      <header className="flex items-center gap-3 border-b @max-[56rem]:gap-2 px-3 py-2 max-[48rem]:flex-wrap">
        <h2 className="shrink-0 font-heading text-base font-semibold @max-[48rem]:sr-only">
          Cluster Map
        </h2>
        <NamespaceScope
          scope={scope}
          namespaces={namespaces}
          open={scopeOpen}
          onOpenChange={openScope}
          onChange={changeScope}
          buttonRef={scopeButton}
        />
        <Input
          aria-label="Filter map"
          placeholder="Filter by name"
          className="h-7 w-40 min-w-24 shrink-[10000]"
          value={wanted.text}
          onChange={(event) =>
            onFilterChange({ ...wanted, text: event.target.value })
          }
        />
        <Button
          variant={wanted.problemsOnly ? "secondary" : "outline"}
          size="sm"
          aria-pressed={wanted.problemsOnly}
          // States are not decided until Pods arrive, so disable it while the map is being built.
          disabled={building}
          focusableWhenDisabled
          onClick={() =>
            onFilterChange({
              ...wanted,
              problemsOnly: !wanted.problemsOnly,
              problemsBefore: undefined,
            })
          }
        >
          Problems only
        </Button>
        <EntryMenu
          label="Filter"
          align="start"
          entries={
            filterEntries.length > 0 ? [...filterEntries, relatedEntry] : []
          }
        />
        {hasApplications && (
          <>
            {/* A closed Tooltip is not conveyed to assistive technology, so also link the same
                text with aria-describedby. */}
            <Tooltip content={BY_APPLICATION_HINT}>
              <Button
                variant={byApplication ? "secondary" : "outline"}
                size="sm"
                aria-pressed={byApplication}
                aria-describedby={byApplicationHintId}
                onClick={() => setByApplication((current) => !current)}
              >
                <GitOpsIcon />
                <span className="@max-[56rem]:sr-only">By application</span>
              </Button>
            </Tooltip>
            <span id={byApplicationHintId} className="sr-only">
              {BY_APPLICATION_HINT}
            </span>
          </>
        )}
        {building && <MapLoading steps={progress} />}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Tooltip content="Zoom out">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Zoom out"
              disabled={scale <= MIN_SCALE}
              focusableWhenDisabled
              onClick={() => zoomBy(-0.1)}
            >
              <MinusIcon />
            </Button>
          </Tooltip>
          <span className="w-10 text-center text-xs text-muted-foreground tabular-nums">
            {Math.round(scale * 100)}%
          </span>
          <Tooltip content="Zoom in">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Zoom in"
              disabled={scale >= MAX_SCALE}
              focusableWhenDisabled
              onClick={() => zoomBy(0.1)}
            >
              <PlusIcon />
            </Button>
          </Tooltip>
          <Tooltip content="Fit to screen">
            <Button
              variant={zoom === "fit" ? "secondary" : "ghost"}
              size="icon-sm"
              aria-label="Fit to screen"
              aria-pressed={zoom === "fit"}
              onClick={() => setZoom("fit")}
            >
              <FitIcon />
            </Button>
          </Tooltip>
          {age && (
            <span className="text-sm whitespace-nowrap text-warning">
              {age}
            </span>
          )}
          <Tooltip content={refreshHint(lastRead)}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Refresh"
              // Also disable it during a background re-read. Pressing it would read the whole
              // cluster again after the current load finishes.
              disabled={loading || reading}
              focusableWhenDisabled
              onClick={onRefresh}
            >
              <RefreshIcon
                className={
                  reading
                    ? "motion-safe:animate-spin motion-reduce:animate-pulse"
                    : undefined
                }
              />
            </Button>
          </Tooltip>
          <EntryMenu label="More" icon={<MoreIcon />} entries={moreEntries} />
        </div>
      </header>
      {banner}
      <MapFilterChips
        filters={menuFilters(wanted)}
        note={
          !wanted.oneZone
            ? ""
            : zones?.kind !== "read"
              ? "Checking zones…"
              : [
                  zoned && zoned.unsure > 0
                    ? `Cannot tell for ${plural(zoned.unsure, "workload")} (hidden): a Node has no zone label.`
                    : "",
                  data && podsIncomplete(data)
                    ? "Not all Pods could be read, so there may be Pods in other zones."
                    : "",
                ]
                  .filter(Boolean)
                  .join(" ")
        }
        onRemove={(id) => onFilterChange(withoutFilter(wanted, id))}
        onClear={() => onFilterChange(withoutMenuFilters(wanted))}
      />
      {error && (
        <p
          role="alert"
          className="px-3 py-2 text-sm break-words text-destructive"
        >
          {data ? `Could not refresh the map: ${error}` : errorText(error)}
        </p>
      )}
      {error && refused.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 px-3 pb-2 text-sm text-muted-foreground">
          <span>
            {notAllowedNote(refused)}
            {scope === null && ` ${singleNamespaceHint}`}
          </span>
          {scope === null && contextNamespace !== null ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => changeScope(contextNamespace)}
            >
              Show only {contextNamespace}
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={() => openScope(true)}>
              Choose a namespace
            </Button>
          )}
          {onShowIdentity && (
            <Button variant="outline" size="sm" onClick={onShowIdentity}>
              Connection Details…
            </Button>
          )}
        </div>
      )}
      {data?.missing && (
        <EmptyScope onShowAll={() => changeScope(null)}>
          Namespace {data.scope} was not found.
        </EmptyScope>
      )}
      {data && model && !building && !data.missing && (
        <MapNotes
          data={data}
          model={model}
          known={knownRows}
          onChooseNamespace={() => openScope(true)}
          onShowIdentity={onShowIdentity}
          onShowCauses={() => {
            onResultClose()
            openedCount.current += 1
            setOpened({ kind: "causes", id: openedCount.current })
            select(null)
          }}
        />
      )}
      {wanted.problemsOnly && knownRows.length > 0 && (
        <KnownFailuresLine
          count={knownRows.length}
          shown={knownShown}
          onChange={setKnownShown}
        />
      )}
      {/* While asking about a requested item outside the scope, do not add the same button. */}
      {data &&
        model &&
        !building &&
        !data.missing &&
        !outOfScope &&
        isEmptyScope(model) && (
          <EmptyScope onShowAll={() => changeScope(null)}>
            {contentUnread(data)
              ? `No workloads, services or ingresses could be read in ${scope}.`
              : `No workloads, services or ingresses in ${scope}.`}
            {data.failed.some(({ kind }) => kind === "Namespace") &&
              ` Whether namespace ${scope} exists could not be checked.`}
          </EmptyScope>
        )}
      {!canvasShown && notices}
      {canvasShown && (
        // biome-ignore lint/a11y/noStaticElementInteractions: it only remembers focus moving in and out; it accepts no operation
        <div
          ref={area}
          className="flex min-h-0 flex-1"
          onFocus={onAreaFocus}
          onBlur={onAreaBlur}
        >
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {notices}
            <ZoomPane
              role="region"
              aria-label="Map canvas"
              // Allow scrolling with arrow keys even before reaching a Button inside.
              tabIndex={0}
              className="flex-1 outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
              scale={scale}
              minScale={MIN_SCALE}
              maxScale={MAX_SCALE}
              onScaleChange={setZoom}
              // When rows arrive and the zoom that fits everything changes, animate rather than
              // shrinking at once.
              animate={moving}
              width={layout.width}
              height={layout.height}
              onResize={setViewport}
              active={active}
            >
              {placeholder
                ? PLACEHOLDER_CARDS.map((card) => {
                    const rect = layout.cards.get(card.id)
                    return (
                      rect && (
                        <PlaceholderCard
                          key={card.id}
                          rect={rect}
                          rows={card.rows.length}
                        />
                      )
                    )
                  })
                : cardViews}
              {origin && edges.length > 0 && (
                <svg
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 overflow-visible"
                  width={layout.width}
                  height={layout.height}
                >
                  <defs>
                    {(["out", "in"] as const).map((direction) => (
                      // Align the center of the base with the end of the line so that the tip
                      // reaches the edge of the target (edgePath stops the line short by the length
                      // of the arrowhead).
                      <marker
                        key={direction}
                        id={`${markerId}-${direction}`}
                        viewBox="0 0 8 8"
                        refX="0"
                        refY="4"
                        markerUnits="userSpaceOnUse"
                        markerWidth={ARROW_LENGTH}
                        markerHeight={ARROW_LENGTH}
                        orient="auto-start-reverse"
                      >
                        <path
                          d="M 0 0 L 8 4 L 0 8 z"
                          className={EDGE_FILL[direction]}
                        />
                      </marker>
                    ))}
                  </defs>
                  {/* When the drawn arrows change, recreate them all so that the dot animations
                      start together. If only the dots of remaining arrows were already moving,
                      they would be out of step with the dots of new arrows on the bundled trunk. */}
                  <g key={drawn.map(({ key }) => key).join(" ")}>
                    {/* Emphasized arrows are also drawn without changing the order. Moving
                        elements restarts the dot animation and puts the dots out of step on the
                        bundled trunk. The other arrows are dimmed, so being underneath does not
                        hide them. */}
                    {drawn.map(({ edge, target, key }) => {
                      // Lines are drawn from sender to receiver. Offset them vertically so that
                      // outgoing and incoming arrows do not overlap. Arrows to targets two or more
                      // columns away share a route per direction and are bundled into one trunk.
                      // Trunks of different directions are separated by offsetting the routes.
                      const d =
                        edge.direction === "out"
                          ? edgePath(origin, target, -4, layout, LANE.out)
                          : edgePath(target, origin, 4, layout, LANE.in)
                      // Line along which dots flow. For incoming arrows, draw the same line from
                      // the selected side and run the dots in reverse. On a bundled trunk, the dots
                      // of every arrow are then spaced equally from the selected side and do not
                      // overlap out of step.
                      const flow =
                        edge.direction === "out"
                          ? d
                          : edgePath(target, origin, 4, layout, LANE.in, true)
                      const hit = tracing && tracedEdges.has(edge)
                      return (
                        <g
                          key={key}
                          data-edge={key}
                          // Arrows to the hovered item are thicker and the others are dimmed. With
                          // nothing hovered, neither.
                          data-traced={tracing ? hit : undefined}
                          className={`${EDGE_STROKE[edge.direction]} data-[traced=false]:opacity-15`}
                        >
                          <path
                            d={d}
                            fill="none"
                            strokeWidth={hit ? 3 : 1.5}
                            strokeDasharray={edge.partial ? "4 3" : undefined}
                            markerEnd={`url(#${markerId}-${edge.direction})`}
                          />
                          {/* Flow dots along the line from sender to receiver so that the
                              direction is clear even with many arrows. With reduced motion,
                              stationary dots do not express direction, so they are not shown.
                              Divide dot size and spacing by the zoom to keep them the same on
                              screen, so that they are visible on a shrunken map. */}
                          <path
                            d={flow}
                            fill="none"
                            strokeWidth={FLOW_DOT / scale}
                            strokeLinecap="round"
                            // Rendering engines differ on whether a zero-length line with round
                            // caps becomes a dot, so give it a tiny length.
                            strokeDasharray={`0.1 ${FLOW_GAP / scale - 0.1}`}
                            style={
                              {
                                "--flow-gap": `${FLOW_GAP / scale}px`,
                              } as React.CSSProperties
                            }
                            data-reverse={edge.direction === "in"}
                            className="motion-safe:animate-flow motion-reduce:hidden data-[reverse=true]:[animation-direction:reverse]"
                          />
                        </g>
                      )
                    })}
                  </g>
                </svg>
              )}
              {/* When there is nothing in the scope, show only the guidance above. */}
              {model && visible.length === 0 && !isEmptyScope(model) && (
                <p className="text-sm text-muted-foreground">
                  {filter.text.trim() === "" &&
                  !filter.problemsOnly &&
                  menuFilters(filter).length === 0
                    ? "Nothing to show"
                    : "No matches"}
                </p>
              )}
            </ZoomPane>
          </div>
          {/* Show the legend while nothing is selected too, keeping the right width reserved (so
              the map does not move on each selection). */}
          <MapSidePanel
            target={
              model && subject ? (
                <MapPanel
                  // Recreate on reselection to reset the scroll to the top.
                  key={JSON.stringify(subject.selection)}
                  model={model}
                  subject={subject}
                  access={access}
                  onSelect={selectInPanel}
                  onOpen={onOpen}
                  onDraft={onDraft}
                  onShowNamespace={onShowNamespace}
                  onShowPolicies={showPolicies}
                  onClose={clearSelection}
                  onTrace={onTrace}
                  // When reachability cannot be shown, no arrows are drawn even for things on the
                  // map, so do not show this, to avoid mistaking the reason.
                  offMap={!origin && access !== null}
                  related={relatedControl}
                  known={known}
                />
              ) : model && application ? (
                <ApplicationPanel
                  key={application.key}
                  model={model}
                  application={application}
                  related={relatedControl}
                  onSelect={selectInPanel}
                  onOpen={onOpen}
                  onClose={clearSelection}
                  onOpenUrl={onOpenUrl}
                  onCopy={onCopy}
                  onOpenArgoCd={onOpenArgoCd}
                  readingArgoCd={readingArgoCd}
                  onLeave={onLeaveApplication}
                />
              ) : null
            }
            result={shownPanel}
            model={model}
            legend={<MapLegend argoCd={(model?.argoCd ?? null) !== null} />}
            width={panelWidth}
            onWidthChange={onPanelWidthChange}
            onSelect={selectInPanel}
            onShow={showOnMap}
            onBack={backToResult}
            onResultClose={clearSelection}
          />
        </div>
      )}
    </section>
  )
}

// Outgoing traffic is blue and incoming is purple. The direction is also clear from the arrowheads.
const EDGE_STROKE = { out: "stroke-flow-out", in: "stroke-flow-in" }
// Amount (px) by which the routes of arrows to targets two or more columns away are offset per
// direction. Arrows of the same direction take the same route.
const LANE = { out: 3, in: -3 }
const EDGE_FILL = { out: "fill-flow-out", in: "fill-flow-in" }
// Size and spacing of the dots flowing along a line (on-screen px). The spacing is passed to flow
// in index.css as --flow-gap.
const FLOW_DOT = 3
const FLOW_GAP = 16

const isSameSelection = (a: MapSelection, b: MapSelection | null) =>
  JSON.stringify(a) === JSON.stringify(b)

const unreadPolicies = (model: ClusterMapModel) =>
  `not all of these could be read: ${model.policyGaps.join(", ")}`

const podsIncomplete = (data: ClusterMapData) =>
  data.truncated.includes("Pod") ||
  data.failed.some(({ kind }) => kind === "Pod")

// How many of the Pods the number in What they share was counted from.
const causeNotes = (data: ClusterMapData | null, model: ClusterMapModel) => [
  ...(data && podsIncomplete(data)
    ? ["Not all Pods could be read. Counted only in the Pods that were read"]
    : []),
  ...(model.scope === null ? [] : [`Counted only in namespace ${model.scope}`]),
]

// Whether a map of a single namespace has no rows at all.
const isEmptyScope = ({ scope, namespaces }: ClusterMapModel) =>
  scope !== null &&
  namespaces.every(
    ({ workloads, loose, applications }) =>
      workloads.length + loose.length + applications.length === 0,
  )

// Guidance when the chosen scope has nothing to show, and a button to move to the whole map.
function EmptyScope({
  onShowAll,
  children,
}: {
  onShowAll: () => void
  children: React.ReactNode
}) {
  const reason = useId()
  return (
    <div className="flex flex-wrap items-center gap-3 border-b px-3 py-2 text-sm text-muted-foreground">
      <p id={reason}>{children}</p>
      <Button
        variant="outline"
        size="sm"
        aria-describedby={reason}
        onClick={onShowAll}
      >
        Show all namespaces
      </Button>
    </div>
  )
}

const cardHeader = (card: Rect | undefined) => card && headerOf(card)

// One step of zooming with buttons and keys. Snaps to 10% increments.
const stepZoom = (scale: number, step: number) =>
  Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round((scale + step) * 10) / 10))

// Zoom keys (map in domain/keys.ts).
function zoomKey(event: KeyboardEvent): "in" | "out" | "reset" | "fit" | null {
  if (matchesKey("map.zoomIn", event)) return "in"
  if (matchesKey("map.zoomOut", event)) return "out"
  if (matchesKey("map.zoomReset", event)) return "reset"
  return matchesKey("map.fit", event) ? "fit" : null
}

// Progress of the first load. The map fills in from skeletons, so only the number of kinds read is
// shown next to the heading.
function MapLoading({ steps }: { steps: MapStep[] | null }) {
  const total = steps?.length ?? 0
  const finished = steps?.filter((step) => step.state !== "reading").length ?? 0
  return (
    <div className="flex min-w-3.5 shrink-[10000] items-center gap-2 overflow-hidden text-xs whitespace-nowrap">
      <Loading
        label={
          total > 0
            ? `Reading the cluster: ${finished} of ${total}`
            : "Reading the cluster…"
        }
      />
      {total > 0 && (
        <Progress
          aria-label="Cluster Map loading"
          value={finished}
          max={total}
          className="w-24"
        />
      )}
    </div>
  )
}

// A row that has not arrived yet. Name widths vary per row so that they look like a list of rows.
function SkeletonRow({ index }: { index: number }) {
  return (
    <div
      className={`flex items-center gap-2 px-1 ${ENTER}`}
      style={{ height: ROW_HEIGHT }}
    >
      <Skeleton className="h-2.5 w-6" />
      <Skeleton
        className={`h-2.5 ${SKELETON_NAME_WIDTHS[index % SKELETON_NAME_WIDTHS.length]}`}
      />
      <Skeleton className="ml-auto h-2.5 w-14" />
    </div>
  )
}

// Placeholder card shown while nothing has arrived. Shows the namespace name and rows in outline
// only.
function PlaceholderCard({ rect, rows }: { rect: Rect; rows: number }) {
  return (
    <div
      className={`absolute overflow-hidden rounded-lg border bg-card ${CARD_MOTION}`}
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
      }}
    >
      <div
        className="flex items-center border-b px-3"
        style={{ height: HEADER_HEIGHT }}
      >
        <Skeleton className="h-3 w-28" />
      </div>
      <div style={{ padding: CARD_PADDING }}>
        {Array.from({ length: rows }, (_, row) => (
          // These are empty rows whose order does not change, so the index is used as key.
          // biome-ignore lint/suspicious/noArrayIndexKey: empty skeleton rows that are not reordered
          <SkeletonRow key={row} index={row} />
        ))}
      </div>
    </div>
  )
}

// One card: a namespace card, or an Argo CD Application card (when arranging by Application).
function MapCardView({
  card,
  rect,
  pending,
  selection,
  access,
  focus,
  onSelect,
  onOpen,
  onTrace,
  onShowPolicies,
  marks,
  offNode,
  marked,
}: {
  card: MapCard
  rect: Rect
  // Parts not yet known in a partial map that arrives stage by stage. null on a fully read map.
  pending: { rows: boolean; pods: boolean } | null
  selection: MapSelection | null
  // Reachability with the selected target. null if nothing is selected or it cannot be shown.
  access: Map<string, AccessPair> | null
  // key of the selected Argo CD Application. Rows it does not manage are dimmed.
  focus: string | null
  onSelect: (selection: MapSelection) => void
  onOpen: (target: ResourceRef) => void
  // When a row or namespace heading is hovered (or focused), and when it is left (null).
  onTrace: (trace: MapTrace | null) => void
  onShowPolicies: (namespace: string) => void
  marks: MapRowMarks | undefined
  // Node whose impact is being viewed, and the rows without a Pod there. null if not viewing.
  offNode: { node: string; rows: ReadonlySet<string> } | null
  // Rows to highlight.
  marked: ReadonlySet<string>
}) {
  const { namespace, application, rows } = card
  const selected = namespace
    ? selection?.type === "namespace" && selection.name === namespace.name
    : selection?.type === "application" && selection.key === application?.key
  // States are not decided until Pods arrive, so until then show neither the border color nor the
  // failure count.
  const podsPending = pending?.pods ?? false
  const isKnown = (key: string) =>
    marks?.get(key)?.some(({ id }) => id === KNOWN_MARK) === true
  const knownCount = rows.filter(
    (row) => row.type === "workload" && isKnown(row.workload.key),
  ).length
  // Matches the border color and also counts Application rows (Degraded).
  const failing = podsPending
    ? 0
    : rows.filter(
        (row) =>
          (row.type === "workload" &&
            row.workload.health === "failing" &&
            !isKnown(row.workload.key)) ||
          (row.type === "application" && row.application.health === "failing"),
      ).length
  const open = (kind: string, namespace: string, name: string) => {
    const target = refOf(kind, namespace, name)
    if (target) onOpen(target)
  }
  // Dim what the selected Application does not manage. Dim nothing if nothing is selected.
  const outside = (argo: ArgoMark[]) =>
    focus !== null && !argo.some((mark) => mark.app === focus)
  // Do not dim highlighted rows.
  const off = (key: string) =>
    offNode?.rows.has(key) === true && !marked.has(key)
  const title = namespace
    ? `Namespace ${namespace.name}`
    : `Application ${application?.name ?? ""}`
  // Hovering a namespace heading emphasizes the arrows to that namespace (the single one gathered
  // to the card, or the per-row arrows).
  const traceNamespace = namespace
    ? () => onTrace({ namespace: namespace.name, key: null, direction: null })
    : undefined
  const leave = () => onTrace(null)
  return (
    // Not a landmark. Regions would grow with the number of cards and fill the landmark list.
    // biome-ignore lint/a11y/useSemanticElements: a map card, not a form control (fieldset)
    <div
      role="group"
      aria-label={title}
      data-health={podsPending ? undefined : card.health}
      data-selected={selected}
      // A map still being built cannot be selected or opened (neither reachability nor states are
      // decided yet).
      inert={pending !== null}
      className={`absolute overflow-hidden rounded-lg border bg-card data-[health=failing]:border-destructive/70 data-[health=progressing]:border-warning/70 data-[selected=true]:ring-2 data-[selected=true]:ring-ring ${CARD_MOTION} ${ENTER}`}
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
      }}
    >
      <header
        data-rows={rows.length > 0 || (pending?.rows ?? false)}
        className="flex items-center gap-2 px-1.5 data-[rows=true]:border-b"
        style={{ height: HEADER_HEIGHT }}
      >
        <Button
          variant="ghost"
          size="xs"
          className="min-w-0 shrink justify-start gap-1.5 text-sm font-semibold"
          aria-pressed={selected}
          title={title}
          onClick={() =>
            namespace
              ? onSelect({ type: "namespace", name: namespace.name })
              : application &&
                onSelect({ type: "application", key: application.key })
          }
          onPointerEnter={traceNamespace}
          onPointerLeave={traceNamespace && leave}
          onFocus={traceNamespace}
          onBlur={traceNamespace && leave}
        >
          {application && <GitOpsIcon className="size-3.5 shrink-0" />}
          <span className="truncate">
            {namespace?.name ?? application?.name}
          </span>
        </Button>
        <span className="ml-auto flex shrink-0 items-center gap-2 pr-1 text-xs text-muted-foreground">
          {application && <SyncLabel sync={application.sync} />}
          {application && <ApplicationErrorMark application={application} />}
          {/* Application health that determines the border color. Shown in the same form as the
              row dots. */}
          {application && (
            <span
              className="flex items-center gap-1"
              title={`Health: ${application.argoHealth || "Unknown"}`}
            >
              <StatusDot tone={application.health} />
              <span className="sr-only">
                Health: {application.argoHealth || "Unknown"}
              </span>
            </span>
          )}
          {failing > 0 && (
            <span className="flex items-center gap-1 text-destructive">
              <WarningIcon className="size-3" />
              {failing} failing
            </span>
          )}
          {knownCount > 0 && <span>{knownCount} known</span>}
          {namespace && namespace.policies.length > 0 && (
            <Button
              variant="ghost"
              size="xs"
              className="h-5 gap-0.5 px-1 font-normal text-muted-foreground"
              title={`NetworkPolicy: ${namespace.policies.join(", ")}`}
              aria-label={`Show NetworkPolicies in ${namespace.name}: ${namespace.policies.join(", ")}`}
              onClick={() => onShowPolicies(namespace.name)}
            >
              <ShieldIcon className="size-3" />
              {namespace.policies.length}
            </Button>
          )}
        </span>
      </header>
      {pending?.rows ? (
        <div style={{ padding: CARD_PADDING }}>
          {Array.from({ length: SKELETON_ROWS }, (_, row) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: empty skeleton rows that are not reordered
            <SkeletonRow key={row} index={row} />
          ))}
        </div>
      ) : (
        rows.length > 0 && (
          <div style={{ padding: CARD_PADDING }}>
            {rows.map((row) =>
              row.type === "application" ? (
                <ApplicationRow
                  key={row.key}
                  application={row.application}
                  selection={selection}
                  focus={focus}
                  off={off(row.key)}
                  onSelect={onSelect}
                />
              ) : row.type === "workload" ? (
                <WorkloadRow
                  key={row.key}
                  workload={row.workload}
                  podsPending={podsPending}
                  selection={selection}
                  pair={access?.get(row.workload.key) ?? null}
                  outside={outside(row.workload.argo)}
                  off={off(row.key)}
                  node={offNode?.node ?? null}
                  onSelect={onSelect}
                  onTrace={onTrace}
                  marks={marks?.get(row.workload.key)}
                />
              ) : row.type === "service" ? (
                <div
                  key={row.key}
                  data-dimmed={
                    off(row.key) ||
                    outside([
                      ...row.service.argo,
                      ...row.service.ingresses.flatMap(
                        (ingress) => ingress.argo,
                      ),
                    ])
                  }
                  data-marked={marked.has(row.key)}
                  className={`flex items-center gap-1 pl-5 text-xs text-muted-foreground ${DIMMED} ${MARKED} ${ENTER}`}
                  style={{ height: ROW_HEIGHT }}
                >
                  <Button
                    variant="ghost"
                    size="xs"
                    data-warning={row.service.warning}
                    // Shrink the note first, before shrinking the buttons of the adjacent Ingress.
                    // Keep the Service name even with an Ingress.
                    className={`${NOTED_ROW} ${row.service.note ? "min-w-24 shrink-[10000]" : row.service.ingresses.length > 0 ? "min-w-16 shrink" : "min-w-0 shrink"}`}
                    aria-current={marked.has(row.key) || undefined}
                    title={`Service ${row.service.name} (${row.service.type})${row.service.note && `: ${row.service.note}`}`}
                    onClick={() =>
                      open("Service", row.service.namespace, row.service.name)
                    }
                  >
                    {row.service.warning && <WarningIcon className="size-3" />}
                    <span className="font-mono text-[10px]">svc</span>
                    <span className="truncate">{row.service.name}</span>
                    {row.service.ports && (
                      <span className="shrink-0">:{row.service.ports}</span>
                    )}
                    {row.service.note && (
                      <span className="min-w-0 shrink-[100000] truncate">
                        {row.service.note}
                      </span>
                    )}
                  </Button>
                  {/* Place marks right after each Service and Ingress. */}
                  <ArgoMarks marks={row.service.argo} />
                  {row.service.ingresses.map((ingress) => (
                    <Fragment key={ingress.name}>
                      <Button
                        variant="ghost"
                        size="xs"
                        data-warning={ingress.warning}
                        className={`${NOTED_ROW} ${ingress.note ? "min-w-24 shrink-[10000]" : "min-w-0 shrink"}`}
                        title={`Ingress ${ingress.name}: ${ingress.hosts.join(", ")}${ingress.note && `. ${ingress.note}`}`}
                        onClick={() =>
                          open("Ingress", ingress.namespace, ingress.name)
                        }
                      >
                        {ingress.warning ? (
                          <WarningIcon className="size-3" />
                        ) : (
                          <ArrowLeftIcon className="size-3" />
                        )}
                        <span className="font-mono text-[10px]">ing</span>
                        <span className="truncate">
                          {ingress.hosts[0] ?? "*"}
                        </span>
                        {ingress.note && (
                          <span className="min-w-0 shrink-[100000] truncate">
                            {ingress.note}
                          </span>
                        )}
                      </Button>
                      <ArgoMarks marks={ingress.argo} />
                    </Fragment>
                  ))}
                </div>
              ) : row.type === "route" ? (
                <RouteRow
                  key={row.key}
                  route={row.route}
                  dimmed={off(row.key) || outside(row.route.argo)}
                  onOpen={() =>
                    open(row.route.kind, row.route.namespace, row.route.name)
                  }
                />
              ) : row.type === "more-routes" ? (
                <div
                  key={row.key}
                  data-dimmed={off(row.key)}
                  className={`flex items-center pl-9 text-xs text-muted-foreground ${DIMMED} ${ENTER}`}
                  style={{ height: ROW_HEIGHT }}
                >
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-5 px-1 font-normal"
                    title={`Select ${row.workload.name} to list all routes`}
                    onClick={() =>
                      onSelect({ type: "workload", key: row.workload.key })
                    }
                  >
                    {row.text}
                  </Button>
                </div>
              ) : (
                <div
                  key={row.key}
                  data-warning={row.loose.warning}
                  data-dimmed={off(row.key) || outside(row.loose.argo)}
                  data-marked={marked.has(row.key)}
                  className={`flex items-center gap-1 px-1 text-xs text-muted-foreground ${DIMMED} data-[warning=true]:text-warning ${MARKED} ${ENTER}`}
                  style={{ height: ROW_HEIGHT }}
                >
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-5 min-w-0 shrink justify-start gap-1 px-1 font-normal"
                    aria-current={marked.has(row.key) || undefined}
                    title={`${row.loose.kind} ${row.loose.name}: ${row.loose.note}`}
                    onClick={() =>
                      open(row.loose.kind, row.loose.namespace, row.loose.name)
                    }
                  >
                    {row.loose.warning && <WarningIcon className="size-3" />}
                    <span className="font-mono text-[10px]">
                      {LOOSE_LABELS[row.loose.kind]}
                    </span>
                    {/* Keep the reason of the mark first and shrink from the name. */}
                    <span className="min-w-16 shrink-[10000] truncate text-left">
                      {row.loose.name}
                    </span>
                    <span className="truncate">{row.loose.note}</span>
                  </Button>
                  <ArgoMarks marks={row.loose.argo} />
                </div>
              ),
            )}
          </div>
        )
      )}
    </div>
  )
}

// Row of a Route that sends traffic to the Service. Adds the host and the name of the parent
// Gateway.
function RouteRow({
  route,
  dimmed,
  onOpen,
}: {
  route: RouteNode
  dimmed: boolean
  onOpen: () => void
}) {
  const via = route.parents.join(", ")
  return (
    <div
      data-warning={route.warning}
      data-dimmed={dimmed}
      className={`flex items-center gap-1 pl-9 text-xs text-muted-foreground ${DIMMED} data-[warning=true]:text-warning ${ENTER}`}
      style={{ height: ROW_HEIGHT }}
    >
      <Button
        variant="ghost"
        size="xs"
        className="h-5 min-w-0 shrink justify-start gap-1 px-1 font-normal"
        title={`${route.kind} ${route.namespace}/${route.name}: ${route.hostText}${via && ` via ${via}`}${route.note && `. ${route.note}`}`}
        onClick={onOpen}
      >
        {route.warning ? (
          <WarningIcon className="size-3" />
        ) : (
          <ArrowLeftIcon className="size-3" />
        )}
        <span className="font-mono text-[10px]">
          {LOOSE_LABELS[route.kind]}
        </span>
        <span className="truncate">{route.hostText}</span>
        {/* If width is short, shrink the note and parent name before the host. */}
        <span className="min-w-0 shrink-[100000] truncate">
          {[route.note, via && `via ${via}`].filter(Boolean).join(" · ")}
        </span>
      </Button>
      <ArgoMarks marks={route.argo} />
    </div>
  )
}

// Argo CD sync status. OutOfSync stands out.
function SyncLabel({ sync }: { sync: string }) {
  return (
    <span
      data-sync={sync}
      className="shrink-0 text-[10px] text-muted-foreground data-[sync=OutOfSync]:font-semibold data-[sync=OutOfSync]:text-warning"
    >
      {sync || "Unknown"}
    </span>
  )
}

// Mark of an error that is blocking sync. Decided by the same function as the reason for keeping
// rows in "Problems only", so that the reason a row remains is visible on the row.
function ApplicationErrorMark({
  application,
}: {
  application: ApplicationNode
}) {
  const errors = applicationErrors(application)
  if (errors.length === 0) return null
  const label = `Errors: ${errors.join("; ")}`
  return (
    <span className="flex shrink-0 items-center text-destructive" title={label}>
      <WarningIcon className="size-3" />
      <span className="sr-only">{label}</span>
    </span>
  )
}

// Mark of the Argo CD Application that manages this resource. The color varies with the sync
// status, and the name is in the title.
function ArgoMarks({ marks }: { marks: ArgoMark[] }) {
  if (marks.length === 0) return null
  const state = marks.some((mark) => mark.prune)
    ? "prune"
    : marks.some((mark) => mark.sync === "OutOfSync")
      ? "out"
      : "synced"
  const label = marks
    .map((mark) => {
      // Prune alone turns the color red, so do not drop it from the wording even when the sync
      // status is unknown.
      const detail = [mark.sync, mark.prune && "will be pruned"]
        .filter(Boolean)
        .join(", ")
      return `Argo CD: ${mark.name}${detail ? ` (${detail})` : ""}`
    })
    .join("\n")
  return (
    <span
      data-state={state}
      className="flex shrink-0 items-center text-muted-foreground data-[state=out]:text-warning data-[state=prune]:text-destructive"
      title={label}
    >
      <GitOpsIcon className="size-3" />
      <span className="sr-only">{label}</span>
    </span>
  )
}

// Row of an Argo CD Application. Selecting it shows what it manages.
function ApplicationRow({
  application,
  selection,
  focus,
  off,
  onSelect,
}: {
  application: ApplicationNode
  selection: MapSelection | null
  focus: string | null
  // No Pod on the Node whose impact is being viewed.
  off: boolean
  onSelect: (selection: MapSelection) => void
}) {
  const selected =
    selection?.type === "application" && selection.key === application.key
  // Do not dim the selected Application or its parents and children.
  const related =
    focus === null ||
    focus === application.key ||
    application.parent === focus ||
    application.children.includes(focus)
  return (
    <div
      data-health={application.health}
      data-selected={selected}
      data-dimmed={!related || (off && !selected)}
      className={`flex items-center gap-1.5 rounded-md pr-1 text-xs data-[health=failing]:bg-destructive/10 data-[selected=true]:bg-accent data-[selected=true]:ring-1 data-[selected=true]:ring-ring ${DIMMED}`}
      style={{ height: ROW_HEIGHT }}
    >
      <Button
        variant="ghost"
        size="xs"
        className="h-5 min-w-0 flex-1 justify-start gap-1.5 px-1 font-normal"
        aria-pressed={selected}
        title={`Application ${application.name}: ${application.sync || "Unknown"}, ${application.argoHealth || "Unknown"}${application.local ? "" : " (another cluster)"}`}
        onClick={() => onSelect({ type: "application", key: application.key })}
      >
        {/* While hovered and pressed the button background darkens, and faint text does not
            reach 4.5:1, so use foreground. */}
        <span className="w-9 shrink-0 text-left font-mono text-[10px] text-muted-foreground group-hover/button:text-foreground group-aria-pressed/button:text-foreground">
          app
        </span>
        <span className="truncate">{application.name}</span>
      </Button>
      <SyncLabel sync={application.sync} />
      <ApplicationErrorMark application={application} />
      <span className="flex w-8 shrink-0 items-center justify-end gap-1">
        <StatusDot tone={application.health} />
      </span>
    </div>
  )
}

const podTitle = (pod: PodNode) =>
  `Pod ${pod.name}: ${pod.status}, ${pod.ready} ready, ${pod.restarts} restarts`

function WorkloadRow({
  workload,
  podsPending,
  selection,
  pair,
  outside,
  off,
  node,
  onSelect,
  onTrace,
  marks = [],
}: {
  workload: WorkloadNode
  // Pods have not arrived yet. Skeletonize the dots, counts, and state colors.
  podsPending: boolean
  selection: MapSelection | null
  pair: AccessPair | null
  // The selected Argo CD Application does not manage this workload.
  outside: boolean
  // Node whose impact is being viewed (null if not viewing), and whether this has no Pod there.
  off: boolean
  node: string | null
  onSelect: (selection: MapSelection) => void
  onTrace: (trace: MapTrace | null) => void
  marks?: readonly MapRowMark[]
}) {
  const selected =
    (selection?.type === "workload" && selection.key === workload.key) ||
    (selection?.type === "pod" &&
      workload.pods.some((pod) => pod.uid === selection.uid))
  const { isolation } = workload
  const dots =
    workload.autoscalers.length > 0 || workload.dnsBlocked
      ? SCALED_DOTS
      : MAX_DOTS
  const restricted =
    isolation !== null && isolation.ingress.length + isolation.egress.length > 0
  // Hovering anywhere on the row (name, Pod dots, marks) emphasizes the arrows to this row. The
  // same when a button inside is focused.
  const trace = () =>
    onTrace({
      namespace: workload.namespace,
      key: workload.key,
      direction: null,
    })
  const leave = () => onTrace(null)
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only draws the arrows emphasized on hover, not an operation. With the keyboard, the same happens on focusing a button inside
    <div
      onPointerEnter={trace}
      onPointerLeave={leave}
      onFocus={trace}
      onBlur={leave}
      data-health={podsPending ? undefined : workload.health}
      data-selected={selected}
      // Dim peers that are not reachable in either direction from the selected target.
      data-dimmed={
        outside ||
        (!selected &&
          (off ||
            (pair?.out?.state === "blocked" && pair.in?.state === "blocked")))
      }
      className={`flex items-center gap-1.5 rounded-md pr-1 text-xs data-[health=failing]:bg-destructive/10 data-[selected=true]:bg-accent data-[selected=true]:ring-1 data-[selected=true]:ring-ring ${DIMMED} ${ENTER}`}
      style={{ height: ROW_HEIGHT }}
    >
      <Button
        variant="ghost"
        size="xs"
        className="h-5 min-w-0 flex-1 justify-start gap-1.5 px-1 font-normal"
        aria-pressed={selection?.type === "workload" && selected}
        title={`${workload.kind} ${workload.name}: ${workload.summary} (${workload.health})`}
        onClick={() => onSelect({ type: "workload", key: workload.key })}
      >
        {/* For kinds with no known abbreviation, show the full name instead of cutting mid-word.
            Truncate only when too long. While hovered and pressed, turn faint text to foreground
            (same as ApplicationRow). */}
        <span
          data-abbreviated={workload.kind in KIND_LABELS}
          className="shrink-0 text-left font-mono text-[10px] text-muted-foreground group-hover/button:text-foreground group-aria-pressed/button:text-foreground data-[abbreviated=false]:max-w-24 data-[abbreviated=false]:truncate data-[abbreviated=true]:w-9"
        >
          {KIND_LABELS[workload.kind] ?? workload.kind}
        </span>
        <span className="truncate">{workload.name}</span>
      </Button>
      <ArgoMarks marks={workload.argo} />
      {/* Warnings stack below the range, leaving width for the name. */}
      {workload.autoscalers.map(({ name, range, warning, title }) => (
        <span
          key={name}
          title={title}
          className="flex shrink-0 flex-col items-end text-[10px] leading-[11px] text-muted-foreground"
        >
          {range}
          {warning && (
            <span className="font-medium text-warning"> {warning}</span>
          )}
        </span>
      ))}
      {workload.dnsBlocked && (
        <span
          title={`Cluster DNS blocked (UDP): ${workload.dnsBlocked}`}
          className="shrink-0 text-[10px] font-medium text-warning"
        >
          DNS blocked
          <span className="sr-only"> (UDP): {workload.dnsBlocked}</span>
        </span>
      )}
      {marks.map(({ id, text, title }) => (
        <span
          key={id}
          title={title}
          className="shrink-0 text-[10px] text-muted-foreground"
        >
          {text}
        </span>
      ))}
      <span className="flex shrink-0 items-center">
        {podsPending && <Skeleton className="h-2.5 w-12" />}
        {workload.pods.slice(0, dots).map((pod) => (
          <Button
            key={pod.uid}
            variant="ghost"
            size="icon-xs"
            // Hovering the dot of the selected Pod keeps the background as dark as when selected.
            // At the ghost shade (selected-hover), the dark failure dot (destructive) falls below
            // 3:1 against the background.
            className={`relative size-3.5 rounded-sm after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-[''] aria-pressed:hover:bg-selected data-[dimmed=true]:opacity-35 data-[dimmed=true]:hover:opacity-100 data-[dimmed=true]:focus-visible:opacity-100 ${ENTER}`}
            aria-label={podTitle(pod)}
            aria-pressed={
              selection?.type === "pod" && selection.uid === pod.uid
            }
            // Also dim the dots of Pods not on the Node whose impact is being viewed. Do not stack
            // it when the whole row is dimmed.
            data-dimmed={
              node !== null &&
              !off &&
              pod.node !== node &&
              !(selection?.type === "pod" && selection.uid === pod.uid)
            }
            title={podTitle(pod)}
            onClick={() => onSelect({ type: "pod", uid: pod.uid })}
          >
            <StatusDot tone={pod.health} />
          </Button>
        ))}
        {workload.pods.length > dots && (
          <span className="pl-0.5 text-[10px] text-muted-foreground">
            +{workload.pods.length - dots}
          </span>
        )}
        {!podsPending && workload.pods.length === 0 && (
          <StatusDot tone="idle" />
        )}
      </span>
      <span
        data-health={podsPending ? undefined : workload.health}
        className="min-w-8 shrink-0 text-right font-mono text-[10px] tabular-nums data-[health=failing]:font-semibold data-[health=failing]:text-destructive data-[health=progressing]:text-warning"
      >
        {podsPending ? (
          <Skeleton className="ml-auto h-2.5 w-6" />
        ) : (
          workload.count
        )}
      </span>
      <span className="flex w-8 shrink-0 items-center justify-end gap-0.5">
        {pair ? (
          <>
            <AccessMark direction="out" access={pair.out} />
            <AccessMark direction="in" access={pair.in} />
          </>
        ) : (
          restricted && (
            <span
              className="text-muted-foreground"
              title={[
                `Ingress: ${isolation.ingress.join(", ") || "not restricted"}`,
                `Egress: ${isolation.egress.join(", ") || "not restricted"}`,
              ].join("\n")}
            >
              <ShieldIcon className="size-3" />
              <span className="sr-only">Restricted by NetworkPolicy</span>
              <span className="sr-only">
                {" "}
                Ingress: {isolation.ingress.join(", ") || "not restricted"}.
                Egress: {isolation.egress.join(", ") || "not restricted"}
              </span>
            </span>
          )
        )}
      </span>
    </div>
  )
}

// Mark of traffic between the selected target and this row. out is from the target to this row, in
// is from this row to the target. So that the shape also tells them apart: an arrow for passing, a
// triangle for only some Pods passing, a prohibition sign for blocked, and a question mark for
// undeterminable.
function AccessMark({
  direction,
  access,
}: {
  direction: EdgeDirection
  access: Access | null
}) {
  if (access === null) return <span className="size-3" />
  const label = `${direction === "out" ? "To this" : "From this"}: ${accessLabel(access)}`
  return (
    <span title={label}>
      <AccessIcon direction={direction} access={access} />
      <span className="sr-only">{label}</span>
    </span>
  )
}
