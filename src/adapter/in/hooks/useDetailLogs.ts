import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { useContainerChoice } from "@/adapter/in/components/container-choice"
import type { LogReading } from "@/adapter/in/components/log-view-options"
import type {
  KeyedLogLine,
  LogFollow,
  LogRequest,
} from "@/adapter/in/hooks/log-follow"
import {
  addedGroups,
  type LogNaming,
  logNameOf,
  namesLabel,
  workloadRanges,
} from "@/adapter/in/hooks/log-view-parts"
import type {
  DetailContext,
  DetailSections,
} from "@/adapter/in/hooks/useDetailSections"
import { useLogEvents } from "@/adapter/in/hooks/useLogEvents"
import { useLogRange } from "@/adapter/in/hooks/useLogRange"
import type { LogSaveRequest } from "@/adapter/in/hooks/useLogSave"
import { isWaiting, useLogWait } from "@/adapter/in/hooks/useLogWait"
import {
  type AddedPods,
  useLogWorkloads,
} from "@/adapter/in/hooks/useLogWorkloads"
import { useOwnChanges } from "@/adapter/in/hooks/useOwnChanges"
import { usePodLogs } from "@/adapter/in/hooks/usePodLogs"
import { useWaitPlace } from "@/adapter/in/hooks/wait-store"
import { zipLogLines } from "@/domain/log"
import { type EventWindow, lineTime } from "@/domain/log-events"
import {
  followNote,
  type LogGroup,
  type LogPod,
  type LogSource,
  type LogWorkload,
  logContainerNames,
  logGroup,
  logPodOf,
  logPods,
  pickSources,
  workloadKey,
  workloadLabels,
} from "@/domain/log-sources"
import {
  logContainers,
  podSelectorOf,
  previousContainersOf,
} from "@/domain/overview"
import { plural } from "@/domain/plural"
import { isSameKind, POD_KIND, type ResourceRef } from "@/domain/resource"

// The value in the Pod selector that is not a Pod name. Pod names cannot use :, so it does not
// collide.
export const ALL_PODS = ""
export const NEW_REVISION = "new:"
export const PREVIOUS_REVISION = "old:"

type Side = "new" | "old"

const NO_LINES: readonly KeyedLogLine[] = []

// The revision per Pod and the newest revision. Also remembered for Pods gone from the list, used
// for marks on remaining lines.
interface Revisions {
  newest: string | null
  // Whether newest is that of the current object. false while the new revision is not yet known,
  // such as right after changing the template.
  decided: boolean
  byPod: ReadonlyMap<string, string>
}

// Adds the revisions of the owned Pods read. Returns the same value if unchanged. Pods whose
// old/new cannot yet be decided are not remembered, so as not to count them on the opposite side.
// While the new revision is unknown, keeps the previously known one and lowers decided, so the
// target of the selected revision does not vanish.
function rememberRevisions(
  known: Revisions,
  workload: DetailSections["workload"],
): Revisions {
  if (!workload) return known
  const newest = workload.newest ?? known.newest
  const decided = workload.newest !== null
  const fresh = (workload.pods?.pods ?? []).flatMap(
    ({ row, revision, isNew }): [string, string][] =>
      isNew !== null && revision && known.byPod.get(row.key) !== revision
        ? [[row.key, revision]]
        : [],
  )
  return newest === known.newest &&
    decided === known.decided &&
    fresh.length === 0
    ? known
    : { newest, decided, byPod: new Map([...known.byPod, ...fresh]) }
}

// Interval (milliseconds) for reading owned Pods while waiting for a word without showing logs
const AWAITING_READ_MS = 30_000
const LEAVES_WAIT = "These logs are waiting for text. Leaving stops the wait."

// The Logs tab of the detail pane. Decides which container of which Pod to follow, follows it and
// builds the values passed to LogView.
// Logs are followed only while the Logs tab is open. While a work screen is open and while the
// cluster tab is hidden, following continues, and arrived lines are shown on return (stopping would
// lose the read lines).
export function useDetailLogs(
  context: DetailContext,
  {
    sections,
    defaultContainer,
    podsTruncated,
    reloadPods,
    readsWorkloads,
    showEvents,
    showOwnChanges = false,
    away = false,
  }: {
    sections: DetailSections
    // The container kubectl makes the default
    defaultContainer: string
    podsTruncated: boolean
    reloadPods: () => void
    // Whether Logs or the screen choosing workloads to follow together is shown
    readsWorkloads: boolean
    // Whether to interleave Pod events between lines
    showEvents: boolean
    // Whether to interleave changes from this app between lines
    showOwnChanges?: boolean
    // Whether following was moved to the bottom panel. While moved, not followed here.
    away?: boolean
  },
) {
  const { api, connectionId, target, object, podTable, tab, visible, brief } =
    context
  const isPod = isSameKind(target.kind, POD_KIND)
  const inLogs = tab === "logs"
  // While waiting for a word to appear, keep following even after moving to another tab
  const [waitId, setWaitId] = useState<number | null>(null)
  const { items } = useWaitPlace()
  const awaiting = isWaiting(items, waitId)
  const follows = inLogs || awaiting

  // For a Pod, itself. For a Deployment and so on, the owned Pods, null until loaded.
  const pods = useMemo<LogPod[] | null>(
    () =>
      isPod
        ? object === null
          ? null
          : [logPodOf(object, previousContainersOf(object))]
        : podTable && logPods(podTable),
    [isPod, object, podTable],
  )
  // While there are 0 owned Pods (a Recreate update and so on), keep using the containers of the
  // last read Pods.
  // Falling back to only the template would drop a selected injected container and lose the read
  // lines.
  const [lastPods, setLastPods] = useState<LogPod[]>([])
  const known = pods?.length ? pods : lastPods
  if (known !== lastPods) setLastPods(known)
  const { names: containers, ephemeral } = useMemo(
    () => logContainerNames(logContainers(object), known),
    [object, known],
  )

  const [memory, setMemory] = useState<Revisions>({
    newest: null,
    decided: false,
    byPod: new Map(),
  })
  const revisions = rememberRevisions(memory, sections.workload)
  if (revisions !== memory) setMemory(revisions)
  const sideOf = useCallback(
    (uid: string): Side | null => {
      const revision = revisions.byPod.get(uid)
      return !revision || revisions.newest === null
        ? null
        : revision === revisions.newest
          ? "new"
          : "old"
    },
    [revisions],
  )

  // The selected Pod. Choose between showing all owned Pods together, only one revision together,
  // or one.
  // If the selected Pod disappears, return to all together. A revision stays selected even if one
  // side has no Pods (so the target does not change the moment the update finishes and lose the
  // lines being read).
  const [chosenPod, setChosenPod] = useState(ALL_PODS)
  const bySide = chosenPod === NEW_REVISION || chosenPod === PREVIOUS_REVISION
  const podNames = useMemo(() => pods?.map(({ name }) => name) ?? null, [pods])
  const pod = isPod
    ? target.name
    : bySide || podNames?.includes(chosenPod)
      ? chosenPod
      : ALL_PODS
  const selectedPods = useMemo(
    () =>
      (pods ?? []).filter(({ name, uid }) =>
        pod === ALL_PODS
          ? true
          : pod === NEW_REVISION
            ? sideOf(uid) === "new"
            : pod === PREVIOUS_REVISION
              ? sideOf(uid) === "old"
              : name === pod,
      ),
    [pods, pod, sideOf],
  )
  const sizes = { new: 0, old: 0 }
  for (const { uid } of pods ?? []) {
    const side = sideOf(uid)
    if (side) sizes[side] += 1
  }

  // The container when one is selected. If a save changed the container name, drop the chosen name
  // and return to the default.
  const {
    name: container,
    missing: defaultMissing,
    choose,
  } = useContainerChoice(containers, defaultContainer, follows)
  // When several are selected. all is everything, including containers added later.
  const [several, setSeveral] = useState<"all" | readonly string[] | null>(null)
  const kept =
    several === null || several === "all"
      ? several
      : several.filter((name) => containers.includes(name))
  // If only one of the selection remains, show it the same as selecting one
  const single =
    kept !== null && kept !== "all" && kept.length === 1 ? kept[0] : container
  const containerKey = JSON.stringify(
    kept === "all" || (kept !== null && kept.length > 1)
      ? kept
      : single
        ? [single]
        : [],
  )
  const chosenContainers = useMemo<string[] | null>(() => {
    const chosen = JSON.parse(containerKey)
    return chosen === "all" ? null : chosen
  }, [containerKey])

  const others = useLogWorkloads(
    context,
    (inLogs && readsWorkloads) || awaiting,
  )
  const ownKey = workloadKey(
    target.kind.kind,
    target.namespace ?? "",
    target.name,
  )
  const labels = useMemo(() => {
    const keys = [ownKey, ...others.added.map(({ key }) => key)]
    return new Map(
      workloadLabels([
        {
          kind: target.kind.kind,
          namespace: target.namespace ?? "",
          name: target.name,
        },
        ...others.added,
      ]).map((label, at) => [keys[at], label]),
    )
  }, [target, ownKey, others.added])

  // Reading mode. The previous run (before the last restart) reverts to the current run when none
  // of the selected Pods and containers have it.
  // Only those with a previous run are read for the previous run.
  const [readingChosen, setReadingChosen] = useState<LogReading>("latest")
  const truncated = !isPod && podsTruncated && (pod === ALL_PODS || bySide)
  const [currentGroups, previousGroups] = useMemo(
    () =>
      [false, true].map((previous) => {
        const taken = new Set<string>()
        return [
          logGroup({
            key: ownKey,
            label: labels.get(ownKey) ?? target.name,
            pods: selectedPods,
            containers: chosenContainers,
            isNew: (uid) => sideOf(uid) === "new",
            previous,
            truncated,
            taken,
          }),
          ...addedGroups(others.added, others.found, labels, previous, taken),
        ]
      }),
    [
      ownKey,
      target.name,
      labels,
      selectedPods,
      chosenContainers,
      sideOf,
      truncated,
      others.added,
      others.found,
    ],
  )
  const previousAvailable = previousGroups.some(
    ({ candidates }) => candidates.length > 0,
  )
  const reading: LogReading =
    readingChosen === "previous" && !previousAvailable
      ? "latest"
      : readingChosen
  const previous = reading === "previous"
  const fromTime = reading === "from"
  const groups = previous ? previousGroups : currentGroups

  // The name prefixed to lines. Not added where it would be identical.
  const withWorkload = others.added.length > 0
  const withPod = withWorkload || (!isPod && (pod === ALL_PODS || bySide))
  const withContainer =
    withWorkload ||
    (chosenContainers === null
      ? containers.length > 1
      : chosenContainers.length > 1)
  const naming: LogNaming = { withWorkload, withPod, withContainer, labels }
  const nameOf = logNameOf(naming)

  const selection = JSON.stringify([
    pod,
    bySide && revisions.newest,
    chosenContainers,
    others.added.map(({ key, container }) => [key, container]),
  ])
  const request: LogRequest | null =
    follows &&
    !away &&
    !fromTime &&
    target.namespace &&
    chosenContainers?.length !== 0
      ? {
          groups,
          selection,
          previous,
          nameOf,
        }
      : null
  const logs = usePodLogs(api, connectionId, request, visible && inLogs)
  const wait = useLogWait(logs.follow, target, {
    id: waitId,
    onChange: setWaitId,
    disabled:
      reading !== "latest"
        ? "Only logs that follow new lines can wait for text."
        : logs.status === "idle"
          ? "There are no logs to follow."
          : null,
  })

  // Text in the From a time input. Kept with the read range even after moving to another tab.
  const [startText, setStartText] = useState("")
  // Logs read from a time. The target is decided when Read is pressed and not re-read when Pods are
  // replaced.
  const { range, session, read, readNext, retry, clear } = useLogRange(
    api,
    connectionId,
  )
  // Text shown when only part is being read. As of the time of reading.
  const [rangeNote, setRangeNote] = useState("")
  const readFrom = (start: string) => {
    const sources = pickSources(currentGroups)
    setRangeNote(followNote(currentGroups, sources, false, "Reading"))
    read(start, sources, nameOf)
  }
  // Number of times the user reselected the target. If it advanced, re-read from the same time. Not
  // advanced when a Pod disappears and the selection drops (the lines of a gone Pod cannot be read
  // again, so keep the read lines).
  const [picks, setPicks] = useState(0)
  const repick = () => setPicks((count) => count + 1)
  const wantedPick = `${picks} ${JSON.stringify(others.added.map(({ key, container }) => [key, container]))}`
  const [readPick, setReadPick] = useState(wantedPick)
  // Read after the added workloads' Pods are read
  const podsKnown = others.added.every(({ key }) => others.found.has(key))
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read only once when the target is reselected
  useEffect(() => {
    if (readPick === wantedPick || !podsKnown) return
    setReadPick(wantedPick)
    if (range) readFrom(range.start)
  }, [wantedPick, podsKnown])
  const setReading = (next: LogReading) => {
    setReadingChosen(next)
    if (next !== "from") clear()
  }

  // The range for showing events. Events outside the range of read lines are not shown, since lines
  // would seem to have been absent.
  const previousWindows = useMemo(() => {
    const windows = new Map<string, EventWindow>()
    if ((!showEvents && !showOwnChanges) || !previous) return windows
    for (const { source, time } of logs.lines) {
      if (time === null) continue
      const { from, to } = windows.get(source.uid) ?? { from: time, to: time }
      windows.set(source.uid, {
        from: from !== null && from < time ? from : time,
        to: to !== null && to > time ? to : time,
      })
    }
    return windows
  }, [showEvents, showOwnChanges, previous, logs.lines])
  const rangeFrom =
    range && (range.dropped ? (range.lines[0]?.time ?? null) : range.start)
  const windowOf = (source: LogSource): EventWindow | null => {
    if (previous) return previousWindows.get(source.uid) ?? null
    if (!fromTime) {
      // After discarding at the limit, from the oldest remaining line
      const kept = logs.kept.find(({ group }) => group === source.group)
      return { from: kept?.dropped ? kept.oldest : null, to: null }
    }
    if (!range || range.readAt === null) return null
    return {
      from: rangeFrom,
      to: range.end ?? lineTime(new Date(range.readAt).toISOString()),
    }
  }
  const written = fromTime ? (range?.lines ?? NO_LINES) : logs.lines
  const events = useLogEvents(context, {
    on: showEvents && inLogs,
    active: inLogs && visible,
    sources: fromTime ? (range?.sources ?? []) : logs.seen,
    windowOf,
    from: fromTime
      ? rangeFrom
      : (written.find(({ time }) => time !== null)?.time ?? null),
  })
  const own = useOwnChanges(context, {
    on: showOwnChanges && inLogs,
    sources: fromTime ? (range?.sources ?? []) : logs.seen,
    windowOf,
    group: ownKey,
    added: others.added,
  })
  const lines = useMemo(
    () =>
      events.lines.length === 0 && own.length === 0
        ? written
        : zipLogLines<KeyedLogLine>([written, events.lines, own]),
    [written, events.lines, own],
  )

  // Once all following ends, re-read the owned Pods. Moves following to Pods replaced by a rollout,
  // and does not leave a gone Pod selected. If the re-read gives the same Pods, following is not
  // restarted, so it does not repeat.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read only once when it ends
  useEffect(() => {
    if (logs.status === "ended") reloadPods()
  }, [logs.status])

  // While waiting for a word, read the owned Pods even without showing logs, so replaced Pods can
  // be followed.
  // While shown, leave it to the effect above and the screen's re-reads.
  const unseenWait = awaiting && !isPod && !(inLogs && visible)
  const latestReload = useRef(reloadPods)
  useLayoutEffect(() => {
    latestReload.current = reloadPods
  })
  const stalled = unseenWait && wait.stalled
  useEffect(() => {
    if (!unseenWait) return
    if (stalled) latestReload.current()
    const timer = setInterval(() => latestReload.current(), AWAITING_READ_MS)
    return () => clearInterval(timer)
  }, [unseenWait, stalled])

  // Old/new marks are attached only when the Pods ever followed include both revisions. Marks are
  // decided by the line's uid, so even a Pod recreated with the same name (StatefulSet) has
  // old-revision and new-revision lines separated.
  // While the new revision is unknown, attach none, so as not to attach the opposite mark.
  const seenSides = new Set(
    (fromTime ? (range?.sources ?? []) : logs.seen).map(({ uid }) =>
      sideOf(uid),
    ),
  )
  const marked =
    revisions.decided && seenSides.has("new") && seenSides.has("old")
  // Rebuild line prefixes only when the marks change
  const nameKey = JSON.stringify([
    withWorkload && [...labels.values()],
    withPod,
    withContainer,
    marked && revisions.newest,
    marked && revisions.byPod.size,
  ])
  // biome-ignore lint/correctness/useExhaustiveDependencies: the values used are gathered in nameKey
  const names = useMemo(() => {
    const label = namesLabel(naming)
    if (label === null) return null
    return {
      label,
      of: (source: LogSource) => {
        const side =
          marked && source.group === ownKey ? sideOf(source.uid) : null
        return side ? `${nameOf(source)} ${side}` : nameOf(source)
      },
    }
  }, [nameKey])

  // One Pod may hold 2 or more Leases
  const leaders = new Map<string, string>()
  for (const { pod, lease } of sections.leader?.leaders ?? []) {
    const before = leaders.get(pod)
    leaders.set(pod, before ? `${before}, ${lease}` : lease)
  }

  return {
    // From an Attempts row, opens logs with that Pod selected. If container is empty, keeps the
    // selected container.
    openPod: (name: string, containerName: string, previousRun: boolean) => {
      setChosenPod(name)
      if (containerName) choose(containerName)
      setSeveral(null)
      setReading(previousRun ? "previous" : "latest")
    },
    // From a container row in the overview, opens that container's logs
    openContainer: (name: string, previousRun: boolean) => {
      choose(name)
      setSeveral(null)
      setReading(previousRun ? "previous" : "latest")
    },
    // Number of notices received that a container restarted while following
    restarts: logs.restarts,
    // Restarts only the failed ones if following; for logs read from a time, re-reads from the
    // unread position
    retry: () => {
      if (fromTime) retry()
      else logs.retry()
    },
    // Passes the running followers and the values needed to continue in the bottom panel. null if
    // not following.
    // After receiving it, set away to true.
    detach: (): LogHandover | null => {
      const follow = logs.detach()
      if (!follow) return null
      setWaitId(null)
      const selector = isPod ? null : podSelectorOf(object)
      return {
        target,
        object,
        follow,
        waitId,
        groups,
        selection,
        naming,
        ownKey,
        // Also follow replaced Pods only when following owned Pods together. When one or one
        // revision is selected, keep that target.
        own:
          pod === ALL_PODS && selector
            ? {
                workload: {
                  key: ownKey,
                  kind: target.kind.kind,
                  namespace: target.namespace ?? "",
                  name: target.name,
                  selector,
                  template: [],
                  container: null,
                },
                containers: chosenContainers,
                pods: { pods, truncated: podsTruncated, error: "" },
              }
            : null,
        added: others.added,
        found: others.found,
        // Which container of which Pod. Added to the title.
        scope: [
          isPod
            ? null
            : pod === ALL_PODS
              ? "all pods"
              : bySide
                ? pod === NEW_REVISION
                  ? "new revision"
                  : "previous revision"
                : pod,
          chosenContainers === null
            ? "all containers"
            : containers.length > 1
              ? chosenContainers.join(", ")
              : null,
          others.added.length > 0
            ? `with ${others.added.map(({ key }) => labels.get(key)).join(", ")}`
            : null,
        ]
          .filter(Boolean)
          .join(", "),
      }
    },
    // Re-reads events, including those stopped for lack of permission
    refreshEvents: events.refresh,
    // What to write to file. Not cut at the number followed at once; all candidates.
    saveRequest: (): LogSaveRequest => ({
      name: target.name,
      sources: groups.flatMap(({ candidates }) => candidates),
      previous,
      truncated: groups.some(({ truncated }) => truncated),
    }),
    others,
    // Text saying that leaving the pane stops waiting
    stops: awaiting ? LEAVES_WAIT : null,
    view: {
      wait,
      podChoice: isPod
        ? null
        : {
            pods: podNames,
            pod,
            // Revisions are shown while there are Pods on both the new and old sides. The selected
            // revision remains even if one side has no Pods.
            revisions: [
              {
                value: NEW_REVISION,
                label: `New revision (${plural(sizes.new, "pod")})`,
              },
              {
                value: PREVIOUS_REVISION,
                label: `Previous revision (${plural(sizes.old, "pod")})`,
              },
            ].filter(
              ({ value }) =>
                value === pod ||
                (revisions.decided && sizes.new > 0 && sizes.old > 0),
            ),
            leaders,
            leaderError: sections.leader?.error ?? "",
            onChange: (pod: string) => {
              setChosenPod(pod)
              repick()
            },
          },
      containers,
      ephemeralContainers: ephemeral,
      container: single,
      defaultContainer,
      defaultMissing: defaultMissing && several === null,
      onContainerChange: (name: string) => {
        choose(name)
        setSeveral(null)
        repick()
      },
      // Selection of multiple containers. One becomes a single selection, all of them becomes all.
      containerSet: {
        value: kept === "all" || (kept && kept.length > 1) ? kept : null,
        onChange: (names: readonly string[]) => {
          if (names.length === 1) {
            choose(names[0])
            setSeveral(null)
          } else setSeveral(names.length >= containers.length ? "all" : names)
          repick()
        },
      },
      reading: {
        value: reading,
        previousAvailable,
        onChange: setReading,
        // Cannot read from a time until the target is known
        canRead: currentGroups.some(({ candidates }) => candidates.length > 0),
        onRead: readFrom,
        text: startText,
        onTextChange: setStartText,
      },
      range: fromTime ? range : null,
      onReadNext: readNext,
      session: JSON.stringify([reading, fromTime ? session : selection]),
      canSave: groups.some(({ candidates }) => candidates.length > 0),
      eventsError: events.error,
      eventsLimit: events.limit,
      eventsExpired: events.expired,
      names,
      followNote: fromTime
        ? range
          ? rangeNote
          : ""
        : followNote(groups, logs.picked, previous),
      // Range per workload when there are added workloads. The first is the open resource.
      workloads: workloadRanges(groups, {
        added: others.added,
        found: others.found,
        namespace: target.namespace,
        kept: logs.kept,
        written,
        brief,
      }),
      lines,
      status: !fromTime
        ? logs.status
        : !range
          ? ("idle" as const)
          : range.reading
            ? ("streaming" as const)
            : ("ended" as const),
      error: brief(fromTime ? (range?.error ?? "") : logs.error),
      reconnecting: logs.reconnecting,
      waiting: logs.waiting,
      dropped: fromTime ? (range?.dropped ?? false) : logs.dropped,
    },
  }
}

// The running followers passed to the bottom panel and the values needed to continue
export interface LogHandover {
  target: ResourceRef
  // The body at the time of moving. Used to decide the target (owner) of changes from this app.
  object: unknown
  follow: LogFollow
  // The wait, if waiting for a word to appear
  waitId: number | null
  groups: readonly LogGroup[]
  selection: string
  naming: LogNaming
  // Key of the open resource's log group
  ownKey: string
  // When re-reading owned Pods to also follow replaced Pods. null if the target is not changed.
  own: {
    workload: LogWorkload
    containers: readonly string[] | null
    pods: AddedPods
  } | null
  added: readonly LogWorkload[]
  found: ReadonlyMap<string, AddedPods>
  scope: string
}

export type DetailLogs = ReturnType<typeof useDetailLogs>
