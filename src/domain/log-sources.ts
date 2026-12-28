// How to decide which targets to follow logs from: which containers exist, which to read
// (allocation within the limit on concurrent follows), and the related sentences.
import { isRecord, list, record, text } from "@/domain/json"
import { MAX_LOG_LINES } from "@/domain/log"
import {
  defaultContainerOf,
  logContainers,
  podSelectorOf,
  podsForLogs,
  uidOf,
} from "@/domain/overview"
import {
  RESOURCE_CATEGORIES,
  type ResourceKind,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"

// Limit on concurrent follows. One follow to the API server is opened per Pod and container pair.
export const MAX_FOLLOWED = 20

// Limit on the number of workloads that can be added with Add workloads. Each addition adds one Pod
// list request every 30 seconds, and reduces the lines kept and follows per workload.
export const MAX_ADDED_WORKLOADS = 5

// One followed target: a Pod and container pair.
export interface LogSource {
  // Which workload it belongs to (LogGroup.key).
  group: string
  namespace: string
  pod: string
  // The Pod uid. A Pod recreated with the same name, like a StatefulSet Pod, is a separate target.
  uid: string
  container: string
}

export interface LogCandidate extends LogSource {
  // Whether it is a new-version Pod. false if undecidable (treated together with the rest).
  isNew: boolean
  // Whether it will write no more (finished Pods, finished init containers and so on).
  finished: boolean
}

// A group of followed targets. The opened resource comes first, followed by those added with Add
// workloads.
export interface LogGroup {
  key: string
  // The shortest name that does not collide.
  label: string
  // In the order they should be read.
  candidates: LogCandidate[]
  // When reading the previous run, the count including those without one. When following the
  // current run, same as the number of candidates.
  total: number
  // What is being counted. containers when reading two or more containers from one Pod.
  unit: "pods" | "containers"
  // Whether the Pod list is cut off by the limit.
  truncated: boolean
  // Number of pairs removed here because they are also in an earlier group.
  overlap: number
}

export const sourceKey = ({
  namespace,
  pod,
  uid,
  container,
}: LogSource): string => `${namespace}/${pod}/${uid}/${container}`

// The parts of one Pod list row used to decide log targets.
export interface LogPod {
  name: string
  uid: string
  namespace: string
  object: unknown
  // Containers that have a previous run (before a restart).
  previous: readonly string[]
}

// Orders the Pods under it in the order their logs should be read. Finished Pods (phase Succeeded
// or Failed) go last, to follow Pods that will still write first within the limit.
export function logPods(table: ResourceTable): LogPod[] {
  const rows = new Map(table.rows.map((row) => [row.name, row]))
  const pods = podsForLogs(table).flatMap((name): LogPod[] => {
    const row = rows.get(name)
    return row
      ? [
          {
            name,
            uid: row.key,
            namespace: row.namespace ?? "",
            object: row.object,
            previous: row.previousContainers ?? [],
          },
        ]
      : []
  })
  return [...pods.filter((pod) => !isOver(pod)), ...pods.filter(isOver)]
}

const isOver = ({ object }: LogPod): boolean => {
  const { phase } = record(record(object).status)
  return phase === "Succeeded" || phase === "Failed"
}

interface PodContainer {
  name: string
  ephemeral: boolean
  finished: boolean
}

// Containers in the Pod definition: regular containers, init containers, then containers added by
// Debug. Includes those not in the workload template, such as injected sidecars.
function containersOf({ object }: LogPod): PodContainer[] {
  const spec = record(record(object).spec)
  const status = record(record(object).status)
  const terminated = (statuses: unknown, name: string) =>
    list(statuses).some(
      (entry) =>
        isRecord(entry) &&
        entry.name === name &&
        isRecord(record(entry.state).terminated),
    )
  const read = (
    containers: unknown,
    ended: (container: Record<string, unknown>, name: string) => boolean,
    ephemeral = false,
  ) =>
    list(containers)
      .filter(isRecord)
      .map((container) => {
        const name = text(container.name)
        return { name, ephemeral, finished: ended(container, name) }
      })
      .filter(({ name }) => name !== "")
  return [
    // Regular containers often run again after stopping. That one will never run again is learned
    // from the follow ending.
    ...read(spec.containers, () => false),
    ...read(
      spec.initContainers,
      (container, name) =>
        // An init container with restartPolicy Always (a sidecar) runs as long as the Pod does.
        container.restartPolicy !== "Always" &&
        terminated(status.initContainerStatuses, name),
    ),
    ...read(
      spec.ephemeralContainers,
      (_, name) => terminated(status.ephemeralContainerStatuses, name),
      true,
    ),
  ]
}

// Names of selectable containers, merged from the Pod definitions under it. Those in the template
// come first, in its order. If Pods have not been read yet or there are none, returns those of the
// template.
export function logContainerNames(
  template: readonly string[],
  pods: readonly LogPod[],
): { names: string[]; ephemeral: string[] } {
  const found = pods.flatMap(containersOf)
  const names = new Set(found.map(({ name }) => name))
  if (names.size === 0) return { names: [...template], ephemeral: [] }
  return {
    names: [
      ...template.filter((name) => names.has(name)),
      ...[...names].filter((name) => !template.includes(name)),
    ],
    ephemeral: [
      ...new Set(
        found.filter(({ ephemeral }) => ephemeral).map(({ name }) => name),
      ),
    ],
  }
}

// The targets of one workload. Pairs are built only from containers the Pod actually has (so as not
// to follow containers absent from old-version Pods and line up failures). taken is the pairs
// placed in earlier groups. The same pair goes only into the earlier group, and this group's pairs
// are added to taken (so that overlapping Pods, as with a ReplicaSet and its parent Deployment, do
// not start follows twice).
export function logGroup({
  key,
  label,
  pods,
  containers,
  isNew = () => false,
  previous,
  truncated,
  taken = new Set(),
}: {
  key: string
  label: string
  // Reading order (logPods).
  pods: readonly LogPod[]
  // Selected containers. Null means all.
  containers: readonly string[] | null
  isNew?: (uid: string) => boolean
  previous: boolean
  truncated: boolean
  taken?: Set<string>
}): LogGroup {
  const owned = pods.flatMap((pod) => {
    const known = containersOf(pod)
    // A Pod whose definition has not been read cannot be said to lack containers, so the selected
    // names are used as is.
    const found =
      known.length > 0
        ? known.filter(({ name }) => !containers || containers.includes(name))
        : (containers ?? []).map((name) => ({ name, finished: false }))
    return found.map(({ name, finished }) => ({
      group: key,
      namespace: pod.namespace,
      pod: pod.name,
      uid: pod.uid,
      container: name,
      isNew: isNew(pod.uid),
      finished: finished || isOver(pod),
      restarted: pod.previous.includes(name),
    }))
  })
  const all = owned.filter((source) => !taken.has(sourceKey(source)))
  for (const source of all) taken.add(sourceKey(source))
  return {
    key,
    label,
    candidates: all
      .filter(({ restarted }) => !previous || restarted)
      .map(({ restarted: _, ...candidate }) => candidate),
    total: all.length,
    unit:
      new Set(all.map(({ uid }) => uid)).size === all.length
        ? "pods"
        : "containers",
    truncated,
    overlap: owned.length - all.length,
  }
}

// The reading order within a workload. following is whether an already started follow is continuing
// (undefined if not started).
// 1. Ongoing follows and those that will still write. If there are new-version and other Pods, take
//    one from each alternately, starting with the new side. Even if ready old Pods alone would fill
//    the limit, new Pods failing to start are always included, and some old ones remain. On each
//    side, ongoing follows come first (so that targets are not swapped every time readiness
//    changes).
// 2. Those whose follow has ended. Their lines remain, so they are kept only when there is room
//    under the limit.
// 3. Finished Pods and init containers.
function readingOrder(
  { candidates }: LogGroup,
  following: ReadonlyMap<string, boolean>,
): LogCandidate[] {
  const tiers: LogCandidate[][] = [[], [], [], []]
  for (const candidate of candidates) {
    const going = following.get(sourceKey(candidate))
    const tier =
      going === true ? 0 : going === false ? 2 : candidate.finished ? 3 : 1
    tiers[tier].push(candidate)
  }
  const [going, waiting, ended, finished] = tiers
  const open = [...going, ...waiting]
  return [
    ...takeTurns([
      open.filter(({ isNew }) => isNew),
      open.filter(({ isNew }) => !isNew),
    ]),
    ...ended,
    ...finished,
  ]
}

// Takes one at a time from each queue in turn.
function takeTurns<T>(queues: readonly (readonly T[])[]): T[] {
  const longest = Math.max(0, ...queues.map((queue) => queue.length))
  return Array.from({ length: longest }, (_, at) => at).flatMap((at) =>
    queues.flatMap((queue) => (at < queue.length ? [queue[at]] : [])),
  )
}

// Picks the targets to follow within the limit. Slots are divided evenly among workloads, and
// leftovers go to workloads that still have candidates.
export function pickSources(
  groups: readonly LogGroup[],
  following: ReadonlyMap<string, boolean> = new Map(),
  max = MAX_FOLLOWED,
): LogCandidate[] {
  return takeTurns(groups.map((group) => readingOrder(group, following))).slice(
    0,
    Math.max(0, max),
  )
}

const number = (value: number) => value.toLocaleString("en-US")

// Whether every pair is in an earlier group.
export const isCovered = ({ total, overlap }: LogGroup): boolean =>
  total === 0 && overlap > 0
const isCounted = (group: LogGroup) => !isCovered(group)

// Lines kept per workload, divided so that a busy one does not push out the lines of other
// workloads. Those whose pairs are all in earlier groups (covered) hold no lines, so they are
// counted only while previously read lines remain.
export const linesKeptEach = (
  workloads: readonly { covered: boolean; lines: number }[],
): number =>
  Math.floor(
    MAX_LOG_LINES /
      Math.max(
        1,
        workloads.filter(({ covered, lines }) => !covered || lines > 0).length,
      ),
  )

// The sentence for when only part is being read. Empty if everything is read. If the list is cut
// off by the limit, only what was read is counted, so + indicates there may actually be more.
export function followNote(
  groups: readonly LogGroup[],
  picked: readonly LogSource[],
  previous = false,
  verb: "Following" | "Reading" = "Following",
): string {
  // The group a pair belongs to can change when the list is re-read, so counting is by pair rather
  // than by the group at start.
  const following = new Set(picked.map(sourceKey))
  const counts = groups.filter(isCounted).map((group) => ({
    label: group.label,
    followed: group.candidates.filter((source) =>
      following.has(sourceKey(source)),
    ).length,
    candidates: group.candidates.length,
    total: group.total,
    plus: group.truncated ? "+" : "",
    unit: group.unit,
  }))
  const of = (label: string) => (groups.length > 1 ? ` of ${label}` : "")
  if (!previous) {
    if (counts.every(({ followed, total, plus }) => followed >= total && !plus))
      return ""
    return `${verb} ${joined(
      counts.map(
        ({ label, followed, total, plus, unit }) =>
          `${followed} of ${number(total)}${plus} ${unit}${of(label)}`,
      ),
    )}`
  }
  // Only Pods in the list that was read can be said not to have restarted.
  const others = counts.some(({ candidates, total }) => candidates < total)
    ? groups.some(({ truncated }) => truncated)
      ? " The others in the part of the list that was read have not restarted."
      : " The others have not restarted."
    : ""
  return `Previous run of ${joined(
    counts.map(({ label, followed, candidates, total, plus, unit }) =>
      candidates > followed
        ? `${followed} of ${number(candidates)}${plus} ${unit} that restarted${of(label)}`
        : `${followed} of ${number(total)}${plus} ${unit}${of(label)}`,
    ),
  )}.${others}`
}

// "a", "a and b", "a, b and c"
export const joined = (parts: readonly string[]): string =>
  parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`

// Workload names. Only colliding ones get the kind (Deployment/web), and the namespace too if they
// still collide.
export function workloadLabels(
  workloads: readonly { kind: string; namespace: string; name: string }[],
): string[] {
  const forms = workloads.map(({ kind, namespace, name }) => [
    name,
    `${kind}/${name}`,
    `${namespace}/${kind}/${name}`,
  ])
  return forms.map(
    (own, at) =>
      own.find((form, level) =>
        forms.every((other, index) => index === at || other[level] !== form),
      ) ?? own[2],
  )
}

// The Pod when a single Pod is open.
export const logPodOf = (
  pod: unknown,
  previous: readonly string[],
): LogPod => ({
  name: text(record(record(pod).metadata).name),
  uid: uidOf(pod),
  namespace: text(record(record(pod).metadata).namespace),
  object: pod,
  previous,
})

// Kinds that can be chosen with Add workloads.
export const LOG_WORKLOAD_KINDS: readonly ResourceKind[] =
  RESOURCE_CATEGORIES.flatMap(({ kinds }) => kinds).filter(({ kind }) =>
    ["Deployment", "StatefulSet", "DaemonSet", "Job"].includes(kind),
  )

// Fields read for that list: the Pod selection, container names and the default container.
export const LOG_WORKLOAD_FIELDS: readonly string[] = [
  "spec/selector",
  "spec/template/metadata/annotations/kubectl.kubernetes.io~1default-container",
  "spec/template/spec/containers/name",
  "spec/template/spec/initContainers/name",
]

// A workload followed together.
export interface LogWorkload {
  key: string
  kind: string
  namespace: string
  name: string
  // Label selector of the Pods under it.
  selector: string
  // Containers of the template.
  template: string[]
  // Container to read. Null means all.
  container: string | null
}

export const workloadKey = (
  kind: string,
  namespace: string,
  name: string,
): string => `${kind}/${namespace}/${name}`

// Built from one list row. The first container to read is the annotated name, as in kubectl logs,
// or else the first. Null for those whose Pod selection is unknown (no selector).
export function logWorkloadOf(
  { kind }: ResourceKind,
  { namespace, name, object }: ResourceRow,
): LogWorkload | null {
  const selector = podSelectorOf(object)
  if (!selector || namespace === null) return null
  const template = logContainers(object)
  const preferred = defaultContainerOf(object)
  return {
    key: workloadKey(kind, namespace, name),
    kind,
    namespace,
    name,
    selector,
    template,
    container: template.includes(preferred) ? preferred : (template[0] ?? null),
  }
}
