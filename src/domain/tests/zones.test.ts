import { expect, it } from "vitest"
import type { WorkloadNode } from "@/domain/cluster-map"
import type { ResourceTable } from "@/domain/resource"
import type { WorkloadPod } from "@/domain/workload-pods"
import {
  NODE_ZONE_FIELDS,
  oneZoneWorkloads,
  readyByZone,
  zoneBlock,
  zoneState,
} from "@/domain/zones"

const LABEL = "topology.kubernetes.io/zone"
const nodes = (
  zones: Record<string, string>,
  truncated = false,
): ResourceTable => ({
  columns: [],
  truncated,
  rows: Object.entries(zones).map(([name, zone]) => ({
    key: name,
    name,
    namespace: null,
    cells: [],
    object: { metadata: { labels: zone ? { [LABEL]: zone } : {} } },
  })),
})
const pod = (node: string, extra: Partial<WorkloadPod> = {}) =>
  ({ node, health: "ok", finished: false, ...extra }) as WorkloadPod
const spread = {
  spec: {
    template: {
      spec: {
        topologySpreadConstraints: [
          { topologyKey: "kubernetes.io/hostname", maxSkew: 5 },
          {
            topologyKey: LABEL,
            maxSkew: 1,
            whenUnsatisfiable: "ScheduleAnyway",
          },
        ],
      },
    },
  },
}

it("lists Ready counts per zone including 0, adding the written constraints", () => {
  const state = zoneState(nodes({ n1: "zone-a", n2: "zone-b", n3: "zone-a" }))
  expect(
    readyByZone(
      state,
      [
        pod("n1"),
        pod("n3"),
        pod("n2", { health: "progressing" }),
        pod("n2", { finished: true }),
      ],
      false,
      spread,
    ),
  ).toBe(
    "Ready by zone: zone-a 2, zone-b 0. Zone spread constraint in the template: maxSkew 1, ScheduleAnyway (applied only when a Pod is scheduled).",
  )
  expect(NODE_ZONE_FIELDS).toEqual([
    "metadata/labels/topology.kubernetes.io~1zone",
  ])
})

it("says Pods on unlabeled Nodes have undecidable zones, and notes if Pods are not fully read", () => {
  const state = zoneState(nodes({ n1: "zone-a", n2: "zone-b", n3: "" }))
  expect(readyByZone(state, [pod("n1"), pod("n3")], true, null)).toBe(
    "Ready by zone: zone-a 1, zone-b 0. Can't determine the zone of 1 ready Pod: no zone label on n3. Not all Pods were read.",
  )
})

it("shows nothing with one zone or fewer, and the reason if unreadable or partial", () => {
  const one = zoneState(nodes({ n1: "zone-a", n2: "" }))
  expect(readyByZone(one, [pod("n1")], false, spread)).toBeNull()
  expect(zoneBlock(one)).toBe("All labeled Nodes are in one zone (zone-a)")
  expect(zoneBlock(zoneState(nodes({ n1: "" })))).toBe(
    `No Node has the label ${LABEL}`,
  )
  const cut = zoneState(nodes({ n1: "zone-a", n2: "zone-b" }, true))
  expect(readyByZone(cut, [pod("n1")], false, null)).toBe(
    "Zones can't be determined: not all Nodes could be read",
  )
  expect(zoneBlock({ kind: "reading" })).toBeNull()
})

it("picks only those with two or more running Pods all in one zone", () => {
  const state = zoneState(nodes({ n1: "a", n2: "a", n3: "b", n4: "" }))
  if (state.kind !== "read") throw new Error(state.kind)
  const workload = (key: string, on: (string | null)[]) =>
    ({ key, live: on.map((node) => ({ node })) }) as WorkloadNode
  expect(
    oneZoneWorkloads(state.zones, [
      workload("one zone", ["n1", "n2"]),
      workload("pending pod", ["n1", "n2", null]),
      workload("two zones", ["n1", "n3"]),
      workload("single", ["n1"]),
      workload("unlabeled", ["n1", "n4"]),
      // Even with an unlabeled Node, it is already known to be in two zones.
      workload("spread", ["n1", "n3", "n4"]),
    ]),
  ).toEqual({ keys: new Set(["one zone", "pending pod"]), unsure: 1 })
})

it("shows names and counts of unlabeled Nodes even without ready Pods", () => {
  const state = zoneState(nodes({ n1: "zone-a", n2: "zone-b", n3: "", n4: "" }))
  expect(readyByZone(state, [pod("n1"), pod("n3")], false, null)).toBe(
    "Ready by zone: zone-a 1, zone-b 0. Can't determine the zone of 1 ready Pod: no zone label on n3. No zone label on 1 Node without ready Pods: n4.",
  )
  expect(readyByZone(state, [], false, null)).toBe(
    "Ready by zone: zone-a 0, zone-b 0. No zone label on 2 Nodes without ready Pods: n3, n4.",
  )
})
