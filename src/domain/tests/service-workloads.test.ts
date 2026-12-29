import { expect, it } from "vitest"
import type { ResourceTable } from "@/domain/resource"
import { servicePortsOf } from "@/domain/service-ports"
import {
  type PodGroup,
  podGroupsOf,
  selectedWorkloads,
} from "@/domain/service-workloads"

const port = (containerPort: number, name = "") => ({
  name,
  port: containerPort,
  protocol: "TCP",
})
const udp = (containerPort: number) => ({
  ...port(containerPort),
  protocol: "UDP",
})
const group = (
  name: string,
  labels: Record<string, string>[],
  ports: ReturnType<typeof port>[],
): PodGroup => ({
  key: name,
  target: { group: "apps", kind: "Deployment", namespace: "shop", name },
  pods: labels.map((labels) => ({ labels, ports })),
})
const ports = (targetPort: number | string) =>
  servicePortsOf({ ports: [{ port: 80, targetPort }] })

it("cautions only when some workloads declare a numeric targetPort, showing distinguishing labels", () => {
  const web = group(
    "web",
    [
      { app: "shop", role: "web", "pod-template-hash": "a", zone: "1" },
      { app: "shop", role: "web", "pod-template-hash": "b", zone: "2" },
    ],
    [port(8080)],
  )
  const worker = group("worker", [{ app: "shop", role: "worker" }], [])
  const found = selectedWorkloads(ports(8080), [web, worker])
  expect(found.rows.map(({ pods, facts }) => [pods, facts])).toEqual([
    [2, ["Port 8080 (TCP) is declared"]],
    [1, ["Port 8080 (TCP) is not declared"]],
  ])
  // Labels added per revision and labels whose values differ within a workload cannot be used to
  // tell them apart.
  expect(found.cautions).toEqual([
    "Port 8080 (TCP) is declared by Deployment web but not by Deployment worker. Declaring a port is optional, so this may be intended. Labels that tell them apart: role (web / worker).",
  ])

  // If all declare it or none do, no caution even with two or more selected.
  const canary = group("canary", [{ app: "shop" }], [port(8080)])
  expect(selectedWorkloads(ports(8080), [web, canary]).cautions).toEqual([])
  expect(selectedWorkloads(ports(9), [web, worker])).toMatchObject({
    cautions: [],
    rows: [{ facts: [] }, { facts: [] }],
  })
})

it("says there is none if no distinguishing label exists, and shows labels on only one side", () => {
  const web = group("web", [{ app: "shop" }], [port(8080)])
  const other = group("other", [{ app: "shop" }], [])
  expect(selectedWorkloads(ports(8080), [web, other]).cautions[0]).toContain(
    "No single label tells them apart.",
  )
  const marked = group("web", [{ app: "shop", tier: "front" }], [port(8080)])
  expect(selectedWorkloads(ports(8080), [marked, other]).cautions[0]).toContain(
    "tier (front / not set)",
  )
  const worker = group("worker", [{ app: "shop", role: "worker" }], [])
  expect(selectedWorkloads(ports(8080), [web, worker]).cautions[0]).toContain(
    "Labels that tell them apart: role (not set / worker).",
  )
})

it("TCP and UDP ports with the same number get separate sentences", () => {
  const dns = group("dns", [{ app: "dns" }], [port(53), udp(53)])
  const other = group("other", [{ app: "dns" }], [])
  const both = servicePortsOf({
    ports: [
      { name: "udp", port: 53, protocol: "UDP" },
      { name: "tcp", port: 53, protocol: "TCP" },
    ],
  })
  expect(selectedWorkloads(both, [dns, other]).rows[0].facts).toEqual([
    "Port 53 (UDP) is declared",
    "Port 53 (TCP) is declared",
  ])
})

it("a named targetPort states that Pods lacking it are not endpoints, without cautioning", () => {
  const web = group("web", [{ app: "a" }], [port(8080, "http")])
  const worker = group("worker", [{ app: "a" }, { app: "a" }], [port(8080)])
  const mixed: PodGroup = {
    ...web,
    key: "mixed",
    pods: [...web.pods, ...worker.pods],
  }
  const found = selectedWorkloads(ports("http"), [web, worker, mixed])
  expect(found.cautions).toEqual([])
  expect(found.rows.map(({ facts }) => facts)).toEqual([
    [],
    ["No pod has a port named http (TCP), so none is an endpoint for port 80"],
    [
      "2 of 3 pods do not have a port named http (TCP), so they are not endpoints for port 80",
    ],
  ])
})

const owner = (kind: string, name: string, apiVersion = "apps/v1") => ({
  apiVersion,
  kind,
  name,
  uid: `uid-${name}`,
  controller: true,
})
const table = (
  rows: { name: string; owner?: object; phase?: string; uid?: string }[],
): ResourceTable => ({
  columns: [],
  truncated: false,
  rows: rows.map(({ name, owner, phase = "Running" }) => ({
    key: name,
    name,
    namespace: "shop",
    cells: [],
    object: {
      metadata: {
        uid: `uid-${name}`,
        ownerReferences: owner ? [owner] : undefined,
      },
      status: { phase },
    },
  })),
})

it("groups Pods by owner, lifting read ReplicaSets to their owners, and not counting finished Pods", () => {
  const pods = table([
    { name: "a", owner: owner("ReplicaSet", "web-1") },
    { name: "b", owner: owner("ReplicaSet", "web-2") },
    { name: "c", owner: owner("StatefulSet", "db") },
    { name: "single" },
    { name: "static", owner: owner("Node", "node-1", "v1") },
    {
      name: "done",
      owner: owner("Job", "seed", "batch/v1"),
      phase: "Succeeded",
    },
  ])
  const names = (found: ReturnType<typeof podGroupsOf>) =>
    found.groups.map(({ target, pods }) => [
      `${target.group}/${target.kind}/${target.name}`,
      pods.length,
    ])
  const direct = podGroupsOf(pods, null)
  expect(direct.unresolved).toEqual(["uid-web-1", "uid-web-2"])
  expect(names(direct)).toEqual([
    ["/Pod/single", 1],
    ["/Pod/static", 1],
    ["apps/ReplicaSet/web-1", 1],
    ["apps/ReplicaSet/web-2", 1],
    ["apps/StatefulSet/db", 1],
  ])
  const owned = podGroupsOf(
    pods,
    table([
      { name: "web-1", owner: owner("Deployment", "web") },
      { name: "web-2", owner: owner("Deployment", "web") },
    ]),
  )
  expect(owned.unresolved).toEqual([])
  expect(names(owned)).toContainEqual(["apps/Deployment/web", 2])
  // An ownerless ReplicaSet is shown as is.
  expect(names(podGroupsOf(pods, table([{ name: "web-1" }])))).toContainEqual([
    "apps/ReplicaSet/web-1",
    1,
  ])
})
