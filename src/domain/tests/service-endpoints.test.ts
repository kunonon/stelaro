import { expect, it } from "vitest"
import type { ResourceTable } from "@/domain/resource"
import {
  endpointsOfPort,
  type ServiceEndpoints,
  serviceEndpoints,
  serviceOf,
} from "@/domain/service-endpoints"
import { podPortsOf, servicePortsOf } from "@/domain/service-ports"

const NOT_READY = "containers with unready status: [web]"

const service = (spec: object = {}) =>
  serviceOf({
    metadata: { name: "web", namespace: "shop" },
    spec: {
      selector: { app: "web" },
      ports: [{ port: 80, targetPort: "http", protocol: "TCP" }],
      ...spec,
    },
  })

interface PodOptions {
  ports?: object[]
  ready?: boolean
  phase?: string
  ip?: string
  deleting?: boolean
}
const podRow = (
  name: string,
  {
    ports = [{ name: "http", containerPort: 8080 }],
    ready = true,
    phase = "Running",
    ip = "10.0.0.1",
    deleting = false,
  }: PodOptions = {},
) => ({
  key: `shop/${name}`,
  name,
  namespace: "shop",
  cells: [name, ready ? "1/1" : "0/1", deleting ? "Terminating" : phase],
  object: {
    metadata: {
      uid: `uid-${name}`,
      labels: { app: "web" },
      ...(deleting && { deletionTimestamp: "2026-12-23T00:00:00Z" }),
    },
    spec: { containers: [{ ports }] },
    status: {
      phase,
      podIP: ip || undefined,
      conditions: [
        {
          type: "Ready",
          status: ready ? "True" : "False",
          message: ready ? "" : NOT_READY,
        },
      ],
    },
  },
})
const pods = (
  rows: ReturnType<typeof podRow>[],
  truncated = false,
): ResourceTable => ({
  columns: ["Name", "Ready", "Status"],
  rows,
  truncated,
})

const endpoint = (name: string, conditions: object = {}, ip = "10.0.0.1") => ({
  addresses: [ip],
  conditions: { ready: true, serving: true, terminating: false, ...conditions },
  targetRef: { kind: "Pod", name, namespace: "shop", uid: `uid-${name}` },
})
const HTTP = [{ name: "", port: 8080, protocol: "TCP" }]
const slice = (endpoints: object[] | null, ports: object[] | null = HTTP) => ({
  metadata: { labels: { "kubernetes.io/service-name": "web" } },
  ports,
  endpoints,
})
const read = (...items: unknown[]) => ({ items, truncated: false })

const rows = ({ backends }: ServiceEndpoints) =>
  backends.map(({ target, state, addresses, reasons }) => [
    target?.name ?? "",
    state,
    addresses.join(" "),
    reasons.join("; "),
  ])
const ready = ({ ports }: ServiceEndpoints) => ports.map(({ ready }) => ready)

it("reads port and targetPort; omitted targetPort equals port, omitted protocol is TCP", () => {
  expect(
    servicePortsOf({
      ports: [
        { port: 80 },
        {
          name: "dns",
          port: 53,
          targetPort: "dns",
          protocol: "UDP",
          nodePort: 30053,
        },
      ],
    }),
  ).toEqual([
    { name: "", port: 80, targetPort: 80, protocol: "TCP", nodePort: null },
    {
      name: "dns",
      port: 53,
      targetPort: "dns",
      protocol: "UDP",
      nodePort: 30053,
    },
  ])
  // Sidecar ports are included; ports of init containers that finish first are not.
  expect(
    podPortsOf({
      spec: {
        containers: [{ ports: [{ containerPort: 53, protocol: "UDP" }] }, {}],
        initContainers: [
          { restartPolicy: "Always", ports: [{ name: "m", containerPort: 9 }] },
          { ports: [{ name: "setup", containerPort: 7 }] },
        ],
      },
    }),
  ).toEqual([
    { name: "", port: 53, protocol: "UDP" },
    { name: "m", port: 9, protocol: "TCP" },
  ])
})

it("a Pod with an unmatched named targetPort is not Ready even if EndpointSlice ready is true", () => {
  const found = serviceEndpoints(
    service(),
    read(slice([endpoint("a"), endpoint("b", {}, "10.0.0.2")], null)),
    pods([
      podRow("a", { ports: [{ name: "web", containerPort: 8080 }] }),
      podRow("b", {
        ports: [{ name: "http", containerPort: 1, protocol: "UDP" }],
      }),
    ]),
  )
  expect(ready(found)).toEqual(["0 of 2"])
  const reason = "No container port named http (TCP)"
  expect(rows(found)).toEqual([
    ["a", "No matching port", "10.0.0.1", reason],
    ["b", "No matching port", "10.0.0.2", reason],
  ])
  expect(found.problem).toBe("No ready endpoints")
})

it("declared but unresolved ports get no assumed cause, using the same text when Pods are unreadable", () => {
  const slices = read(slice([endpoint("a")], []))
  const text = "Service port 80 is not in the EndpointSlice"
  expect(
    rows(serviceEndpoints(service(), slices, pods([podRow("a")]))),
  ).toEqual([["a", "No matching port", "10.0.0.1", text]])
  const alone = serviceEndpoints(service(), slices, null)
  expect(rows(alone)).toEqual([["a", "No matching port", "10.0.0.1", text]])
  // If Pods cannot be read, no denominator is shown.
  expect(ready(alone)).toEqual(["0"])
})

it("endpoints with only some ports stay Ready, note the missing ones and sort before complete ones", () => {
  const two = service({
    ports: [
      { name: "http", port: 80, targetPort: "http" },
      { name: "metrics", port: 90, targetPort: "metrics" },
    ],
  })
  const http = { name: "http", port: 8080, protocol: "TCP" }
  const metrics = { name: "metrics", port: 9090, protocol: "TCP" }
  const found = serviceEndpoints(
    two,
    read(
      slice([endpoint("full")], [http, metrics]),
      slice([endpoint("part", {}, "10.0.0.2")], [http]),
      slice(
        [endpoint("starting", { ready: false }, "10.0.0.3")],
        [http, metrics],
      ),
    ),
    pods([
      podRow("full", {
        ports: [
          { name: "http", containerPort: 8080 },
          { name: "metrics", containerPort: 9090 },
        ],
      }),
      podRow("part"),
      podRow("starting", { ready: false }),
    ]),
  )
  expect(ready(found)).toEqual(["2 of 3", "1 of 3"])
  expect(found.problem).toBe("")
  expect(rows(found)).toEqual([
    [
      "starting",
      "Not ready",
      "10.0.0.3:8080,9090",
      // The Pod's message is shown as is. Nothing is added to ports resolved in the EndpointSlice.
      NOT_READY,
    ],
    ["part", "Ready", "10.0.0.2:8080", "No container port named metrics (TCP)"],
    ["full", "Ready", "10.0.0.1:8080,9090", ""],
  ])
})

it("keeps matching but unlisted Pods first, saying only whether they have an IP and are unlisted", () => {
  const found = serviceEndpoints(
    service(),
    read(slice([endpoint("a")])),
    pods([
      podRow("a"),
      podRow("new", { ip: "", ready: false, phase: "Pending" }),
      podRow("other"),
      podRow("job", { phase: "Succeeded" }),
    ]),
  )
  expect(ready(found)).toEqual(["1 of 3"])
  expect(rows(found)).toEqual([
    [
      "new",
      "Not an endpoint",
      "",
      `${NOT_READY}; No pod IP yet; Not in any EndpointSlice`,
    ],
    ["other", "Not an endpoint", "", "Not in any EndpointSlice"],
    ["a", "Ready", "10.0.0.1:8080", ""],
  ])
  expect(found.backends[0].podStatus).toBe("Pending 0/1")
})

it("when EndpointSlices are unreadable or partial, does not guess whether they are endpoints", () => {
  const unread = serviceEndpoints(service(), null, pods([podRow("a")]))
  expect(rows(unread)).toEqual([["a", "Unknown", "", ""]])
  expect(ready(unread)).toEqual(["—"])
  expect(unread.problem).toBe("")
  expect(unread.notes).toEqual([])

  const partial = serviceEndpoints(
    service(),
    { items: [slice([endpoint("a")])], truncated: true },
    pods([podRow("a"), podRow("b")]),
  )
  expect(rows(partial)).toEqual([
    ["b", "Unknown", "", ""],
    ["a", "Ready", "10.0.0.1:8080", ""],
  ])
  expect(ready(partial)).toEqual(["—"])
})

it("when the Pod list is cut off, shows no denominator or 'none' judgment", () => {
  const numeric = service({ ports: [{ port: 80, targetPort: 9999 }] })
  const found = serviceEndpoints(
    numeric,
    read(slice([endpoint("a")])),
    pods([podRow("a")], true),
  )
  expect(ready(found)).toEqual(["1"])
  expect(found.ports[0].undeclared).toBe(false)
  expect(found.notes).toEqual([
    "Only the first 5,000 pods were read. Some pods are not shown.",
  ])
  const none = serviceEndpoints(
    numeric,
    read(slice(null, null)),
    pods([], true),
  )
  expect(none.notes.join()).not.toContain("match app=web")
})

it("if no container declares a numeric targetPort, states only that fact without changing state", () => {
  const numeric = service({ ports: [{ port: 80, targetPort: 9999 }] })
  const found = serviceEndpoints(
    numeric,
    read(slice([endpoint("a")], [{ name: "", port: 9999, protocol: "TCP" }])),
    pods([podRow("a")]),
  )
  expect(found.ports[0].undeclared).toBe(true)
  expect(rows(found)).toEqual([["a", "Ready", "10.0.0.1:9999", ""]])
})

it("counts terminating endpoints separately even if ready, and says serving ones may still receive", () => {
  const found = serviceEndpoints(
    service(),
    read(
      slice([
        endpoint("a"),
        // A Service with publishNotReadyAddresses has ready true even while terminating.
        endpoint("old", { ready: true, terminating: true }, "10.0.0.2"),
        endpoint(
          "gone",
          { ready: false, serving: false, terminating: true },
          "10.0.0.3",
        ),
      ]),
    ),
    pods([
      podRow("a"),
      podRow("old", { deleting: true }),
      podRow("gone", { deleting: true, ready: false }),
    ]),
  )
  expect(ready(found)).toEqual(["1 of 1, 2 terminating"])
  expect(found.backends.map(({ state }) => state)).toEqual([
    "Terminating",
    "Terminating, still serving",
    "Ready",
  ])
})

it("one row per Pod showing both IPv4 and IPv6; during updates takes the non-terminating one", () => {
  const found = serviceEndpoints(
    service(),
    read(
      slice([endpoint("a")]),
      slice([endpoint("a", {}, "fd00::1")]),
      slice([endpoint("b", { ready: false, terminating: true }, "10.0.0.2")]),
      slice([endpoint("b", {}, "10.0.0.2")]),
    ),
    pods([podRow("a"), podRow("b")]),
  )
  expect(ready(found)).toEqual(["2 of 2"])
  expect(rows(found)).toEqual([
    ["a", "Ready", "10.0.0.1:8080 [fd00::1]:8080", ""],
    ["b", "Ready", "10.0.0.2:8080", ""],
  ])
})

it("keeps hostNetwork Pods sharing an IP separate, grouping by IP only endpoints without a target", () => {
  const manual = { addresses: ["192.0.2.1"], conditions: {} }
  const found = serviceEndpoints(
    service(),
    read(slice([endpoint("a"), endpoint("b"), manual]), slice([manual])),
    pods([podRow("a"), podRow("b")]),
  )
  expect(rows(found)).toEqual([
    // Unwritten conditions count as ready (API definition).
    ["", "Ready", "192.0.2.1:8080", ""],
    ["a", "Ready", "10.0.0.1:8080", ""],
    ["b", "Ready", "10.0.0.1:8080", ""],
  ])
  expect(ready(found)).toEqual(["3 of 3"])
})

it("does not judge ports for a headless Service without ports", () => {
  const found = serviceEndpoints(
    service({ clusterIP: "None", ports: undefined }),
    read(slice([endpoint("a")], null)),
    pods([podRow("a", { ports: [] })]),
  )
  expect(found.ports).toEqual([])
  expect(rows(found)).toEqual([["a", "Ready", "10.0.0.1", ""]])
  expect(found.problem).toBe("")
})

it("describes no selector, no matching Pods, only finished Pods and publishing by setting", () => {
  const notes = (
    spec: object,
    slices: unknown[],
    rows: ReturnType<typeof podRow>[] | null,
  ) =>
    serviceEndpoints(service(spec), read(...slices), rows && pods(rows)).notes
  expect(notes({ selector: undefined }, [], null)).toEqual([
    "This service has no selector",
    "No EndpointSlices found for this service",
  ])
  expect(notes({}, [slice(null, null)], [])).toEqual(["No pods match app=web"])
  expect(
    notes({}, [slice(null, null)], [podRow("j", { phase: "Failed" })]),
  ).toEqual(["Only finished pods match app=web"])
  expect(
    notes({ publishNotReadyAddresses: true }, [slice([])], [podRow("a")]),
  ).toEqual([
    "Not ready pods are published as ready (publishNotReadyAddresses)",
  ])
})

it("per-port endpoint counts include only endpoints that resolved the port", () => {
  const [port] = service().ports
  expect(
    endpointsOfPort(port, [
      slice([endpoint("a"), endpoint("b", { ready: false })]),
      slice([endpoint("c")], []),
      slice([endpoint("d", { terminating: true })]),
      slice([endpoint("e")], [{ name: "", port: 8080, protocol: "UDP" }]),
      slice(null, null),
    ]),
  ).toEqual({ ready: 1, total: 2, terminating: 1 })
})

it("references to endpoint Pods carry no uid, and endpoints without uid open by name", () => {
  const named = {
    metadata: { labels: { "kubernetes.io/service-name": "web" } },
    ports: [{ name: "", port: 80, protocol: "TCP" }],
    endpoints: [
      { addresses: ["10.0.0.1"], targetRef: { kind: "Pod", name: "a" } },
    ],
  }
  expect(
    serviceEndpoints(service(), read(named), null).backends[0].target,
  ).toEqual({ group: "", kind: "Pod", namespace: "shop", name: "a" })
})
