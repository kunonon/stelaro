// Decides which workload failures on the map are new and which have settled. Used by the watch on
// hidden tabs and by the known-failure marks.
import {
  buildClusterMap,
  type ClusterMapData,
  type ClusterMapModel,
  type Health,
  isProblem,
  type NamespaceNode,
  WORKLOAD_KINDS,
  type WorkloadNode,
  worstHealth,
} from "@/domain/cluster-map"
import { plural } from "@/domain/plural"
import { type KnownResource, knownId } from "@/domain/saved-cluster"
import type { Notice } from "@/domain/waiting"

// Same shape as WatchEvent in Rust's cluster_watch.rs.
export type ClusterWatchEvent =
  | { kind: "read"; map: ClusterMapData }
  // This read failed. It reads again after an interval.
  | { kind: "failed"; error: string }
  // Stopped. signIn means authentication expired.
  | { kind: "stopped"; error: string; signIn: boolean }

export type WorkloadState = Pick<
  WorkloadNode,
  "kind" | "namespace" | "name" | "summary" | "health"
> & { id: string }

// Kinds the watch reads (same as WATCHED in Rust's cluster_watch.rs).
const WATCHED: readonly string[] = [...WORKLOAD_KINDS, "Pod"]

type Named = Pick<WorkloadNode, "group" | "kind" | "namespace" | "name">

// The shape kept in the settings file. It counts as the same thing even if recreated with a
// different uid.
export const knownResourceOf = ({
  group,
  kind,
  namespace,
  name,
}: Named): KnownResource => ({ kind: `${group}/${kind}`, namespace, name })

export const workloadId = (workload: Named) =>
  knownId(knownResourceOf(workload))

const workloadsIn = ({ namespaces }: ClusterMapModel) =>
  namespaces.flatMap(({ workloads }) => workloads)

export const workloadStates = (data: ClusterMapData): WorkloadState[] =>
  workloadsIn(buildClusterMap(data)).map((workload) => ({
    id: workloadId(workload),
    kind: workload.kind,
    namespace: workload.namespace,
    name: workload.name,
    summary: workload.summary,
    health: workload.health,
  }))

// How long a state must last to count as settled. The kubelet resets the restart wait
// (CrashLoopBackOff) once a container keeps running for 10 minutes. Anything shorter would mistake
// a Pod that runs for a few minutes before crashing as settled.
export const STEADY_MS = 10 * 60_000
// If more time than this has passed since the last look, the state cannot be said to have lasted in
// between, so measuring starts over.
const MAX_GAP_MS = 5 * 60_000

// Those that remain settled. Per ID, the time first seen and the time last seen.
export type Steady = ReadonlyMap<string, { since: number; last: number }>

export const isReady = (health: Health) => health === "ok" || health === "done"

// seen is what was read this time and whether it is settled. Those not seen this time are kept as
// before (only one namespace may be read).
export function observeSteady(
  before: Steady,
  seen: Iterable<readonly [id: string, settled: boolean]>,
  now: number,
): Steady {
  const after = new Map(before)
  for (const [id, settled] of seen) {
    const last = before.get(id)
    if (!settled) after.delete(id)
    else
      after.set(id, {
        since: last && now - last.last <= MAX_GAP_MS ? last.since : now,
        last: now,
      })
  }
  return after
}

export const isSteady = (steady: Steady, id: string): boolean => {
  const seen = steady.get(id)
  return seen !== undefined && seen.last - seen.since >= STEADY_MS
}

// The memory of the watch.
export interface FailureMemory {
  // Already notified, or failing since reading started.
  told: ReadonlySet<string>
  // Kinds that have been read at least once.
  kinds: ReadonlySet<string>
  steady: Steady
}
export const NO_FAILURE_MEMORY: FailureMemory = {
  told: new Set(),
  kinds: new Set(),
  steady: new Map(),
}

// No kind's state is decided without reading these (failures are learned from Pods, and a
// Deployment's Pods from ReplicaSets).
const NEEDED = ["ReplicaSet", "Pod"]
const isWhole = (
  { failed, truncated }: Pick<ClusterMapData, "failed" | "truncated">,
  kind: string,
) =>
  !truncated.includes(kind) && !failed.some((failure) => failure.kind === kind)

// Whether the workload states on the map may be used to decide that they have settled.
export const statesAreSure = (
  data: Pick<ClusterMapData, "failed" | "truncated">,
) => NEEDED.every((kind) => isWhole(data, kind))

// Selects the failures to notify from the states read this time. Failures present when a kind is
// first read are pre-existing and are not notified. Once notified, one is not notified again until
// a settled state (became ready, scaled to 0, deleted) persists. Known ones are remembered but not
// notified, so that removing the mark does not immediately notify them as new failures.
export function newFailures(
  { told, kinds, steady: before }: FailureMemory,
  data: ClusterMapData,
  known: ReadonlySet<string>,
  now: number,
): { memory: FailureMemory; fresh: WorkloadState[] } {
  const states = new Map(workloadStates(data).map((state) => [state.id, state]))
  const failing = [...states.values()].filter(
    ({ health }) => health === "failing",
  )
  // What is not visible while reading is incomplete cannot be said to be gone.
  const complete = watchGaps(data) === ""
  const steady = observeSteady(
    before,
    (statesAreSure(data) ? [...told] : []).flatMap((id) => {
      const state = states.get(id)
      if (!state) return complete ? [[id, true] as const] : []
      return [[id, !isProblem(state.health)] as const]
    }),
    now,
  )
  const over = new Set([...told].filter((id) => isSteady(steady, id)))
  const unseen = failing.filter(({ id }) => !told.has(id))
  const wasRead = ({ kind }: WorkloadState) =>
    NEEDED.every((needed) => kinds.has(needed)) &&
    (kinds.has(kind) || !WATCHED.includes(kind))
  return {
    memory: {
      told: new Set([
        ...[...told].filter((id) => !over.has(id)),
        ...unseen.map(({ id }) => id),
      ]),
      kinds: new Set([
        ...kinds,
        // A kind cut off at the count limit is always cut off, so it counts as read.
        ...WATCHED.filter(
          (kind) => !data.failed.some((failure) => failure.kind === kind),
        ),
      ]),
      steady: new Map([...steady].filter(([id]) => !over.has(id))),
    },
    fresh: unseen.filter((state) => wasRead(state) && !known.has(state.id)),
  }
}

// The sentence for the kinds the watch could not read. Empty if none.
export function watchGaps({
  failed,
  truncated,
}: Pick<ClusterMapData, "failed" | "truncated">): string {
  const unread = failed.filter(({ kind }) => WATCHED.includes(kind))
  const cut = truncated.filter(
    (kind) =>
      WATCHED.includes(kind) &&
      !unread.some((failure) => failure.kind === kind),
  )
  return [
    unread.length > 0 &&
      `Could not read ${unread.map(({ kind }) => kind).join(", ")}: ${unread[0].reason}.`,
    cut.length > 0 && `Only part of these could be read: ${cut.join(", ")}.`,
  ]
    .filter(Boolean)
    .join(" ")
}

// Number of names listed in a notification.
const NAMED = 3

const titled = ({ kind, namespace, name }: WorkloadState) =>
  `${kind} ${namespace ? `${namespace}/` : ""}${name}`

// A sentence that combines the failures found in one read into one. cluster is the connection name.
export function failuresFound(
  fresh: readonly WorkloadState[],
  cluster: string,
): { text: string; notice: Notice } {
  const title = `${plural(fresh.length, "new failure")} in ${cluster}`
  const more = fresh.length - NAMED
  return {
    text: fresh
      .map((failure) => `${titled(failure)}: ${failure.summary}`)
      .join("\n"),
    notice: {
      title,
      body:
        fresh.slice(0, NAMED).map(titled).join(", ") +
        (more > 0 ? `, and ${more} more` : ""),
    },
  }
}

// A failure on the map marked as known. It is still treated as known while it briefly looks like it
// is getting ready during a restart.
export const isKnownProblem = (
  workload: WorkloadNode,
  known: ReadonlySet<string>,
) =>
  known.size > 0 &&
  isProblem(workload.health) &&
  known.has(workloadId(workload))

export const knownProblems = (
  model: ClusterMapModel,
  known: ReadonlySet<string>,
): WorkloadNode[] =>
  workloadsIn(model).filter((workload) => isKnownProblem(workload, known))

// The map without the rows of known failures. The border color is also decided again from the
// remaining rows.
export const withoutKnown = (
  namespaces: NamespaceNode[],
  known: ReadonlySet<string>,
): NamespaceNode[] =>
  namespaces.map((namespace) => {
    const workloads = namespace.workloads.filter(
      (workload) => !isKnownProblem(workload, known),
    )
    return workloads.length === namespace.workloads.length
      ? namespace
      : {
          ...namespace,
          workloads,
          health: worstHealth([
            ...workloads.map(({ health }) => health),
            ...namespace.applications.map(({ health }) => health),
          ]),
        }
  })
