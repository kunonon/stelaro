import type { WorkloadNode } from "@/domain/cluster-map"
import { list, record, text } from "@/domain/json"
import { plural } from "@/domain/plural"
import type { ResourceTable } from "@/domain/resource"
import type { WorkloadPod } from "@/domain/workload-pods"

const ZONE_LABEL = "topology.kubernetes.io/zone"

// Fields read from the Node list.
export const NODE_ZONE_FIELDS: readonly string[] = [
  `metadata/labels/${ZONE_LABEL.replace("/", "~1")}`,
]

// Looks up the zone name from a Node name. Empty string for unlabeled Nodes.
export type NodeZones = ReadonlyMap<string, string>

// What is known about zones. single means one zone or fewer, so talking about skew is meaningless.
// unread means unreadable or partial, so undecidable.
export type ZoneState =
  | { kind: "reading" }
  | { kind: "unread"; reason: string }
  // nodes is the number of Nodes read.
  | { kind: "single"; reason: string; nodes: number }
  | { kind: "read"; zones: NodeZones }

// The reason zone filtering is known to be impossible. null if not known yet or possible.
export const zoneBlock = (state: ZoneState | null): string | null =>
  state?.kind === "unread"
    ? `Zones can't be determined: ${state.reason}`
    : state?.kind === "single"
      ? state.reason
      : null

// The number of Nodes in the cluster. null if not read.
export const nodeCount = (state: ZoneState | null): number | null =>
  state?.kind === "read"
    ? state.zones.size
    : state?.kind === "single"
      ? state.nodes
      : null

export const zoneNames = (zones: NodeZones): string[] =>
  [...new Set(zones.values())]
    .filter((zone) => zone !== "")
    .sort((a, b) => a.localeCompare(b))

export function zoneState(table: ResourceTable): ZoneState {
  // If not fully read, there may be other zones without Pods.
  if (table.truncated)
    return { kind: "unread", reason: "not all Nodes could be read" }
  const zones = new Map(
    table.rows.map(({ name, object }) => [
      name,
      text(record(record(record(object).metadata).labels)[ZONE_LABEL]),
    ]),
  )
  const names = zoneNames(zones)
  if (names.length > 1) return { kind: "read", zones }
  return {
    kind: "single",
    nodes: zones.size,
    reason:
      names.length === 1
        ? `All labeled Nodes are in one zone (${names[0]})`
        : `No Node has the label ${ZONE_LABEL}`,
  }
}

// Zone spreading constraints written in the template. Lists only written values, without saying
// whether they are satisfied.
function zoneConstraints(object: unknown): string[] {
  const spec = record(record(record(record(object).spec).template).spec)
  return list(spec.topologySpreadConstraints)
    .map(record)
    .filter(({ topologyKey }) => topologyKey === ZONE_LABEL)
    .map(({ maxSkew, whenUnsatisfiable, minDomains }) =>
      [
        `maxSkew ${maxSkew}`,
        text(whenUnsatisfiable) || "DoNotSchedule",
        ...(typeof minDomains === "number" ? [`minDomains ${minDomains}`] : []),
      ].join(", "),
    )
}

// A list of names. Shows only the first ones if many.
const some = (names: string[]) =>
  names.length > 3
    ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`
    : names.join(", ")

// The line above the workload's Pod table. "Ready by zone: zone-a 3, zone-b 0". null if nothing to
// show.
export function readyByZone(
  state: ZoneState,
  pods: readonly WorkloadPod[],
  // Whether the Pod list is cut off at the limit.
  truncated: boolean,
  object: unknown,
): string | null {
  if (state.kind === "unread") return zoneBlock(state)
  if (state.kind !== "read") return null
  const ready = pods.filter(
    ({ health, finished }) => health === "ok" && !finished,
  )
  const { zones } = state
  const counts = zoneNames(zones).map(
    (zone) =>
      `${zone} ${ready.filter(({ node }) => zones.get(node) === zone).length}`,
  )
  const unknown = ready.filter(({ node }) => !zones.get(node))
  // Nodes with unknown zone not named in the text above.
  const named = new Set(unknown.map(({ node }) => node))
  const unlabeled = [...zones]
    .filter(([node, zone]) => zone === "" && !named.has(node))
    .map(([node]) => node)
  const constraints = zoneConstraints(object)
  return [
    `Ready by zone: ${counts.join(", ")}.`,
    ...(unknown.length > 0
      ? [
          `Can't determine the zone of ${plural(unknown.length, "ready Pod")}: no zone label on ${some([...new Set(unknown.map(({ node }) => node || "an unknown Node"))])}.`,
        ]
      : []),
    ...(unlabeled.length > 0
      ? [
          `No zone label on ${plural(unlabeled.length, "Node")} without ready Pods: ${some(unlabeled)}.`,
        ]
      : []),
    ...(truncated ? ["Not all Pods were read."] : []),
    ...(constraints.length > 0
      ? [
          `Zone spread constraint in the template: ${constraints.join("; ")} (applied only when a Pod is scheduled).`,
        ]
      : []),
  ].join(" ")
}

// Keys of workloads with two or more running Pods all in one zone, and the number of undecidable
// workloads.
export function oneZoneWorkloads(
  zones: NodeZones,
  workloads: readonly WorkloadNode[],
): { keys: Set<string>; unsure: number } {
  const keys = new Set<string>()
  let unsure = 0
  for (const { key, live } of workloads) {
    // Pods without a Node yet are in no zone.
    const placed = live.flatMap(({ node }) => (node ? [zones.get(node)] : []))
    if (placed.length < 2) continue
    const found = new Set(placed.filter(Boolean))
    if (found.size > 1) continue
    if (placed.every(Boolean)) keys.add(key)
    else unsure += 1
  }
  return { keys, unsure }
}
