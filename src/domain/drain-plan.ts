// What would block draining a Node, and what would be lost. Decided only from what was read; when
// something cannot be read, it does not claim there are no blockers.
import type { ResultLine } from "@/domain/change"
import { type BudgetState, evictionCheck, isDeleting } from "@/domain/eviction"
import { list, record, text } from "@/domain/json"
import { NODE_FIT_FIELDS, nodeFit } from "@/domain/node-fit"
import { isMirrorPod, staysOnNode } from "@/domain/node-pods"
import { checkNodeTerms, nodeSelectorText } from "@/domain/node-selector"
import { uidOf } from "@/domain/overview"
import { controllerOf } from "@/domain/owners"
import { plural } from "@/domain/plural"
import { holdsResources } from "@/domain/pod-requests"
import { podClaimsOf } from "@/domain/pod-volumes"
import { type Listed, listedNote } from "@/domain/read-note"
import {
  NODE_PLACE_FIELDS,
  type NodePlace,
  nodePlaceOf,
  type Volume,
  volumeOf,
} from "@/domain/storage"

export const DRAIN_NODE_FIELDS: readonly string[] = [
  ...new Set([...NODE_PLACE_FIELDS, ...NODE_FIT_FIELDS]),
]

// One Pod can be in two or more. This is the order shown in the UI.
export const DRAIN_GROUPS = [
  "budget",
  "refused",
  "pinned",
  "unmanaged",
  "emptyDir",
  "noFit",
  "undecided",
  "clear",
  "terminating",
  "stays",
] as const
export type DrainGroup = (typeof DRAIN_GROUPS)[number]

export interface DrainPod {
  uid: string
  namespace: string
  name: string
  object: unknown
  groups: DrainGroup[]
  // Evidence. Includes names of PodDisruptionBudgets and PersistentVolumes.
  facts: string[]
  // The reason not to send it, because it would always be rejected.
  problem?: string
}

export interface DrainPlan {
  pods: DrainPod[]
  // Pods to send evictions for (including those with a problem).
  evict: DrainPod[]
  // What can be said about the whole.
  notes: string[]
}

export interface DrainReads {
  pods: Listed
  budgets: Listed
  volumes: Listed
  nodes: Listed
}

const keyOf = (pod: unknown) => {
  const { namespace, name } = record(record(pod).metadata)
  return { namespace: text(namespace), name: text(name), uid: uidOf(pod) }
}

// Whether a PersistentVolume used by the Pod cannot leave this Node.
function volumeFacts(
  pod: unknown,
  node: string,
  volumes: Listed,
  bound: ReadonlyMap<string, { name: string; volume: Volume }>,
  nodes: Listed,
  others: readonly NodePlace[],
): { pinned: string[]; undecided: string[] } {
  const pinned: string[] = []
  const undecided: string[] = []
  const { namespace } = keyOf(pod)
  const volumesNote = listedNote("PersistentVolumes", volumes)
  for (const { claim } of podClaimsOf(pod)) {
    const found = bound.get(`${namespace}/${claim}`)
    if (!found) {
      undecided.push(
        volumesNote ||
          `No PersistentVolume is bound to PersistentVolumeClaim ${claim}`,
      )
      continue
    }
    const { location, nodeSelector } = found.volume
    if (location?.kind === "node") {
      pinned.push(
        `PersistentVolume ${found.name} is a directory on ${nodeSelector === null ? "a node" : node}`,
      )
      continue
    }
    if (nodeSelector === null) continue
    const usable = others.some((other) =>
      checkNodeTerms(nodeSelector, other).some(
        (checked) =>
          checked.length > 0 && checked.every(({ fits }) => fits !== false),
      ),
    )
    if (usable) continue
    const nodesNote = listedNote("nodes", nodes)
    if (nodesNote) undecided.push(nodesNote)
    else
      pinned.push(
        `No other node can use PersistentVolume ${found.name} (${nodeSelectorText(nodeSelector)})`,
      )
  }
  return { pinned, undecided }
}

// Returns an example reason only when it is known that not a single other Ready Node matches the
// terms.
function fitFact(
  pod: unknown,
  ready: readonly { name: string; object: unknown }[],
): string | null {
  // The current Node name is not a condition on the recreated Pod.
  const { nodeName: _, ...spec } = record(record(pod).spec)
  const reasons: string[] = []
  for (const { name, object } of ready) {
    const { unmet } = nodeFit(spec, object)
    if (unmet.length === 0) return null
    reasons.push(`${name}: ${unmet[0].text}`)
  }
  return reasons.length === 0
    ? null
    : `No other Ready node meets its conditions (${reasons[0]}${reasons.length > 1 ? `, and ${plural(reasons.length - 1, "more node")}` : ""})`
}

// Volumes whose contents are deleted with the Pod. Per-Pod PersistentVolumeClaims (ephemeral) do
// not come back either, just like emptyDir.
export function lostVolumes(pod: unknown): string[] {
  const volumes = list(record(record(pod).spec).volumes).map(record)
  const named = (key: string) =>
    volumes
      .filter((volume) => key in volume)
      .map(({ name }) => text(name))
      .join(", ")
  const [empty, ephemeral] = [named("emptyDir"), named("ephemeral")]
  return [
    ...(empty ? [`emptyDir ${empty}`] : []),
    ...(ephemeral ? [`Ephemeral volume ${ephemeral}`] : []),
  ]
}

// copies is the uids of the copies this tab made with Debug. Null if the Pod list cannot be read or
// was only partly read.
export function drainPlan(
  node: string,
  reads: DrainReads,
  copies: ReadonlySet<string> = new Set(),
): DrainPlan | null {
  const { budgets, volumes, nodes } = reads
  if (reads.pods.items === null || reads.pods.truncated) return null
  const bound = new Map(
    (volumes.items ?? []).flatMap((object) => {
      const volume = volumeOf(object)
      const name = text(record(record(object).metadata).name)
      return volume.claim && volume.phase === "Bound"
        ? [
            [
              `${volume.claim.namespace}/${volume.claim.name}`,
              { name, volume },
            ] as const,
          ]
        : []
    }),
  )
  const others = (nodes.items ?? [])
    .map((object) => ({ object, place: nodePlaceOf(object) }))
    .filter(({ place }) => place.name !== node)
  const ready = others
    .filter(({ place }) => place.ready === "Ready")
    .map(({ object, place }) => ({ name: place.name, object }))
  const places = others.map(({ place }) => place)
  // Per PodDisruptionBudget, the number of Pods that each use up one of the allowed disruptions.
  const shares = new Map<string, { budget: BudgetState; count: number }>()

  const pods = reads.pods.items.map((object): DrainPod => {
    const pod = { ...keyOf(object), object }
    const only = (group: DrainGroup, ...facts: string[]): DrainPod => ({
      ...pod,
      groups: [group],
      facts,
    })
    if (isDeleting(object)) return only("terminating")
    if (isMirrorPod(object))
      return only("stays", "Static pod, which the kubelet runs from a file")
    const controller = controllerOf(object)
    // Finished Pods are deleted regardless of their owner (same as kubectl drain).
    if (!holdsResources(object))
      return only("clear", "Finished, so only its record and logs are removed")
    if (staysOnNode(object))
      return only("stays", `Managed by DaemonSet ${controller?.name}`)

    const groups = new Set<DrainGroup>()
    const facts: string[] = []
    const add = (group: DrainGroup, ...lines: string[]) => {
      if (lines.length === 0) return
      groups.add(group)
      for (const line of lines) if (!facts.includes(line)) facts.push(line)
    }
    const check = evictionCheck(object, budgets)
    if (check.state === "blocked") add("budget", check.reason)
    else if (check.state === "refused") add("refused", check.reason)
    else if (check.state === "unknown") add("undecided", check.reason)
    else if (check.note) facts.push(check.note)
    if (check.state === "blocked" || check.state === "open") {
      const { budget } = check
      if (budget) {
        const key = `${budget.namespace}/${budget.name}`
        const count = (shares.get(key)?.count ?? 0) + 1
        shares.set(key, { budget, count })
      }
    }
    const { pinned, undecided } = volumeFacts(
      object,
      node,
      volumes,
      bound,
      nodes,
      places,
    )
    add("pinned", ...pinned)
    add("undecided", ...undecided)
    if (controller === null)
      add(
        "unmanaged",
        copies.has(pod.uid)
          ? "Debug copy made from this tab. No controller recreates it"
          : "No controller recreates it",
      )
    else if (ready.length > 0) {
      const fact = fitFact(object, ready)
      if (fact) add("noFit", fact)
    }
    add("emptyDir", ...lostVolumes(object))
    return {
      ...pod,
      groups:
        groups.size > 0
          ? DRAIN_GROUPS.filter((group) => groups.has(group))
          : ["clear"],
      facts,
      ...(check.state === "refused" && { problem: check.reason }),
    }
  })

  const nodesNote = listedNote("nodes", nodes)
  return {
    pods,
    evict: pods.filter(
      ({ groups }) =>
        !groups.includes("stays") && !groups.includes("terminating"),
    ),
    notes: [
      ...(["PodDisruptionBudgets", "PersistentVolumes"] as const).flatMap(
        (what, at) => {
          const note = listedNote(what, at === 0 ? budgets : volumes)
          return note ? [note] : []
        },
      ),
      ...(nodesNote
        ? [`${nodesNote}. It is not known whether the pods fit on other nodes.`]
        : ready.length === 0
          ? [
              "There is no other Ready node, so pods that are recreated stay Pending.",
            ]
          : []),
      ...[...shares.values()].flatMap(({ budget, count }) =>
        budget.allowed !== null && budget.allowed > 0 && count > budget.allowed
          ? [
              `PodDisruptionBudget ${budget.name} in ${budget.namespace} allows ${plural(budget.allowed, "disruption")} now and covers ${count} pods here, so they leave in turns.`,
            ]
          : [],
      ),
    ],
  }
}

// The Pods that evictions are actually sent for.
export const sentPods = ({ evict }: DrainPlan): DrainPod[] =>
  evict.filter(({ problem }) => problem === undefined)

// The Pods in that group.
export const inGroup = (plan: DrainPlan, group: DrainGroup): DrainPod[] =>
  plan.pods.filter(({ groups }) => groups.includes(group))

// A started drain. Only the Pods shown in plan are tracked.
export interface Drain {
  id: string
  node: string
  // uids of the Pods to send evictions for and of the Pods already being deleted before the start.
  pods: ReadonlySet<string>
  // Whether the cordon is done (also when it was cordoned before the start).
  cordoned: boolean
  // uids of the Pods whose eviction was accepted.
  evicted: ReadonlySet<string>
}

export interface DrainProgress {
  // Pods in the plan that are still on the Node.
  left: number
  // Of those, the ones whose eviction has not been accepted and whose deletion has not started.
  remaining: number
  // DaemonSet Pods remaining on the Node.
  daemons: number
  // Pods that arrived after the plan and should not remain.
  arrived: number
}

export function drainProgress(
  { pods: planned, evicted }: Pick<Drain, "pods" | "evicted">,
  pods: readonly unknown[],
): DrainProgress {
  const left = pods.filter((pod) => planned.has(uidOf(pod)))
  return {
    left: left.length,
    // A list read right after acceptance may not carry the mark yet.
    remaining: left.filter(
      (pod) => !isDeleting(pod) && !evicted.has(uidOf(pod)),
    ).length,
    daemons: pods.filter((pod) => staysOnNode(pod) && !isMirrorPod(pod)).length,
    arrived: pods.filter((pod) => !planned.has(uidOf(pod)) && !staysOnNode(pod))
      .length,
  }
}

// One line for a drain. If progress is null, the Pods on the Node have not been read yet. running
// means evictions have not all been sent. waiting is the number of Pods per name of the
// PodDisruptionBudget being waited on.
export function drainLine(
  { node, pods: { size }, cordoned }: Drain,
  progress: DrainProgress | null,
  {
    running,
    waiting,
  }: { running: boolean; waiting: ReadonlyMap<string, number> },
): ResultLine {
  if (!running && !cordoned)
    return {
      tone: "failed",
      text: `Nothing was evicted, because ${node} could not be confirmed as cordoned.`,
    }
  if (progress === null)
    return {
      tone: "progress",
      text: `Draining ${node}: ${plural(size, "pod")}`,
    }
  const { left, remaining, daemons, arrived } = progress
  if (running || (left > 0 && remaining === 0)) {
    const held = [...waiting]
    const total = held.reduce((sum, [, count]) => sum + count, 0)
    const stopping = left - remaining
    return {
      tone: "progress",
      text: [
        `Draining ${node}: ${left} of ${plural(size, "pod")} left`,
        ...(stopping > 0 ? [`${stopping} terminating`] : []),
        ...(running && total > 0
          ? [
              `${total} waiting for PodDisruptionBudget ${held.map(([name]) => name).join(", ")}`,
            ]
          : []),
      ].join(", "),
    }
  }
  if (remaining > 0)
    return {
      tone: "failed",
      text: `The drain of ${node} stopped. ${plural(remaining, "pod")} ${remaining === 1 ? "was" : "were"} not evicted. The node was left cordoned.`,
    }
  return {
    tone: arrived > 0 ? "note" : "done",
    text: [
      `Drained ${node}. It was left cordoned.`,
      ...(daemons > 0
        ? [
            `${plural(daemons, "DaemonSet pod")} ${daemons === 1 ? "stays" : "stay"}.`,
          ]
        : []),
      ...(arrived > 0
        ? [
            `${plural(arrived, "pod")} came to it after the check. Run a drain check on the node again.`,
          ]
        : []),
    ].join(" "),
  }
}
