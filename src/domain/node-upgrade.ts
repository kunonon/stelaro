// The kubelet versions and the Pods remaining on cordoned Nodes, seen during Node replacement.
// Whether it has finished cannot be decided from this.
import { evictionCheck, isDeleting } from "@/domain/eviction"
import { record, text } from "@/domain/json"
import { isCordoned } from "@/domain/node-fit"
import { isMirrorPod, staysOnNode, terminatingFacts } from "@/domain/node-pods"
import type { Listed } from "@/domain/read-note"
import type { ServerVersion } from "@/domain/server-version"
import { NODE_PLACE_FIELDS, nodePlaceOf } from "@/domain/storage"
import { skewText } from "@/domain/version-skew"

export const UPGRADE_NODE_FIELDS: readonly string[] = [
  ...NODE_PLACE_FIELDS,
  "status/nodeInfo/kubeletVersion",
]

export interface UpgradeNode {
  name: string
  // Empty if unreadable.
  version: string
  ready: "Ready" | "Not ready" | "Unknown"
  cordoned: boolean
}

export function upgradeNode(object: unknown): UpgradeNode {
  const { name, ready } = nodePlaceOf(object)
  const { nodeInfo } = record(record(object).status)
  return {
    name,
    ready,
    version: text(record(nodeInfo).kubeletVersion),
    cordoned: isCordoned(object),
  }
}

export interface VersionGroup {
  version: string
  nodes: string[]
  skew: ReturnType<typeof skewText>
}

// Nodes per version, newest first.
export function versionGroups(
  nodes: readonly UpgradeNode[],
  server: ServerVersion | null,
): VersionGroup[] {
  const groups = new Map<string, string[]>()
  for (const { version, name } of nodes)
    groups.set(version, [...(groups.get(version) ?? []), name])
  return [...groups]
    .sort(([a], [b]) => b.localeCompare(a, "en", { numeric: true }))
    .map(([version, nodes]) => ({
      version,
      nodes,
      skew: skewText(version, server),
    }))
}

// Does not assume these are why eviction stalls; only lists the facts that could be read.
export function leftFacts(
  pod: unknown,
  budgets: Listed,
  now: number,
): string[] {
  const check = isDeleting(pod) ? null : evictionCheck(pod, budgets)
  return [
    ...terminatingFacts(pod, now),
    ...(check?.state === "open" && check.note ? [check.note] : []),
    ...(check?.state === "blocked" || check?.state === "refused"
      ? [check.reason]
      : []),
  ]
}

// Pods that should move off a cordoned Node, and DaemonSet Pods that stay. Static Pods are counted
// in neither.
export const splitPods = <T>(
  pods: readonly T[],
  objectOf: (pod: T) => unknown,
): { left: T[]; daemons: number } => {
  const own = pods.filter((pod) => !isMirrorPod(objectOf(pod)))
  const left = own.filter((pod) => !staysOnNode(objectOf(pod)))
  return { left, daemons: own.length - left.length }
}
