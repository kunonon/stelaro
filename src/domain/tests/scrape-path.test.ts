import { expect, it } from "vitest"
import type { Listed } from "@/domain/read-note"
import { monitorOf, scrapeStages } from "@/domain/scrape-path"

const listed = (...items: unknown[]): Listed => ({
  items,
  error: "",
  truncated: false,
})
const NONE: Listed = { items: null, error: "", truncated: false }

const serviceMonitor = (spec: Record<string, unknown> = {}) =>
  monitorOf({
    apiVersion: "monitoring.coreos.com/v1",
    kind: "ServiceMonitor",
    metadata: { uid: "m", namespace: "shop", name: "web", labels: { a: "1" } },
    spec: {
      selector: { matchLabels: { app: "web" } },
      endpoints: [{ port: "metrics" }],
      ...spec,
    },
  }) as NonNullable<ReturnType<typeof monitorOf>>

const prometheus = (spec: Record<string, unknown>, namespace = "shop") => ({
  metadata: { name: "main", namespace },
  spec,
})

const service = (
  name: string,
  labels: Record<string, string>,
  namespace = "shop",
) => ({
  metadata: { name, namespace, labels },
  spec: {
    selector: { app: name },
    ports: [{ name: "metrics", port: 80, targetPort: 8080 }],
  },
})

const pod = (name: string, phase = "Running", namespace = "shop") => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name, namespace, labels: { app: "web" } },
  spec: {
    containers: [{ name: "c", ports: [{ name: "http", containerPort: 8080 }] }],
  },
  status: { phase },
})

const run = (over: Partial<Parameters<typeof scrapeStages>[0]> = {}) =>
  scrapeStages({
    monitor: serviceMonitor(),
    prometheuses: [
      {
        kind: "Prometheus",
        ...listed(prometheus({ serviceMonitorSelector: {} })),
      },
    ],
    namespaceLabels: null,
    namespaceError: "",
    candidates: listed(service("web", { app: "web" })),
    pods: NONE,
    ...over,
  })
const withSpec = (spec: Record<string, unknown>, namespace = "shop") =>
  run({
    prometheuses: [
      { kind: "Prometheus", ...listed(prometheus(spec, namespace)) },
    ],
  }).stages[0]

it("an unwritten selector selects nothing, and an empty selector selects everything", () => {
  expect(withSpec({}).items[0].text).toBe(
    "Selects no ServiceMonitor: serviceMonitorSelector is not set",
  )
  expect(withSpec({ serviceMonitorSelector: {} }).state).toBe("done")
  expect(
    withSpec({ serviceMonitorSelector: { matchLabels: { a: "2" } } }).items[0]
      .text,
  ).toBe("Wants labels a=2; this ServiceMonitor has a=1")
})

it("without a namespace selector looks only at the Prometheus namespace; cannot decide if labels are unreadable", () => {
  expect(withSpec({ serviceMonitorSelector: {} }, "monitoring").state).toBe(
    "failed",
  )
  const wants = {
    serviceMonitorSelector: {},
    serviceMonitorNamespaceSelector: { matchLabels: { scrape: "yes" } },
  }
  expect(
    run({
      prometheuses: [{ kind: "Prometheus", ...listed(prometheus(wants)) }],
      namespaceError: "forbidden",
    }).stages[0],
  ).toMatchObject({ state: "unknown" })
  expect(
    run({
      prometheuses: [{ kind: "Prometheus", ...listed(prometheus(wants)) }],
      namespaceLabels: {},
    }).stages[0].items[0].text,
  ).toBe("Wants namespace labels scrape=yes; namespace shop has no labels")
})

it("if the Prometheus list is unreadable and nothing matches, does not say there is none", () => {
  const [selected] = run({
    prometheuses: [
      {
        kind: "Prometheus",
        items: null,
        error: "forbidden",
        truncated: false,
      },
      { kind: "PrometheusAgent", ...listed() },
    ],
  }).stages
  expect(selected).toMatchObject({
    state: "unknown",
    text: "",
    notes: ["Could not read Prometheus resources: forbidden"],
  })
  expect(
    run({ prometheuses: [{ kind: "Prometheus", ...listed() }] }).stages[0].text,
  ).toBe("No Prometheus or PrometheusAgent was found")
})

it("a Prometheus with ignoreNamespaceSelectors counts only targets in its own namespace", () => {
  const monitor = serviceMonitor({ namespaceSelector: { any: true } })
  const elsewhere = listed(service("web", { app: "web" }, "other"))
  const ignoring = run({
    monitor,
    candidates: elsewhere,
    prometheuses: [
      {
        kind: "Prometheus",
        ...listed(
          prometheus({
            serviceMonitorSelector: {},
            ignoreNamespaceSelectors: true,
          }),
        ),
      },
    ],
  }).stages[1]
  expect(ignoring.state).toBe("failed")
  expect(ignoring.notes[0]).toContain(
    "ignores namespaceSelector, so only namespace shop counts",
  )
  expect(run({ monitor, candidates: elsewhere }).stages[1].state).toBe("done")
})

it("with nothing selectable, shows wanted labels and close candidates' labels without reaching the port stage", () => {
  const chain = run({
    monitor: serviceMonitor({
      selector: { matchLabels: { app: "web", tier: "front" } },
    }),
    candidates: listed(
      service("near", { app: "web" }),
      service("far", { x: "y" }),
    ),
  })
  expect(chain.stuck).toBe("target")
  expect(chain.stages[1].notes).toEqual([
    "Wants labels app=web, tier=front in namespace shop.",
    "Service shop/near has app=web.",
    "Service shop/far has x=y.",
  ])
  // If they do not all fit, show the count of the rest.
  const many = run({
    monitor: serviceMonitor({ selector: { matchLabels: { app: "web" } } }),
    candidates: listed(
      ...["a", "b", "c", "d", "e"].map((name) => service(name, { x: name })),
    ),
  })
  expect(many.stages[1].notes).toHaveLength(5)
  expect(many.stages[1].notes[4]).toBe("2 more Services do not match either.")
  expect(chain.stages[2].state).toBe("unreached")
  expect(
    run({ candidates: { items: null, error: "denied", truncated: false } })
      .stages[1],
  ).toMatchObject({
    state: "unknown",
    text: "Could not read Services: denied",
  })
})

it("checks port against Service port names and targetPort against Pod ports", () => {
  expect(run().stuck).toBeNull()
  const missing = run({
    monitor: serviceMonitor({ endpoints: [{ port: "web" }] }),
  })
  expect(missing.stuck).toBe("port")
  expect(missing.stages[2].items[0].text).toBe(
    "Not found. Service ports: metrics (80)",
  )
  const monitor = serviceMonitor({ endpoints: [{ targetPort: "http" }] })
  expect(
    run({ monitor, pods: listed(pod("web-1")) }).stages[2].items[0].state,
  ).toBe("done")
  expect(
    run({
      monitor,
      pods: { items: null, error: "denied", truncated: false },
    }).stages[2].items[0],
  ).toMatchObject({ state: "unknown", text: "Could not read Pods: denied" })
  expect(
    run({ monitor: serviceMonitor({ endpoints: [] }) }).stages[2].state,
  ).toBe("failed")
  // A list cut off at the limit does not report that the port is missing.
  expect(
    run({
      monitor: serviceMonitor({ endpoints: [{ port: "web" }] }),
      candidates: {
        items: [service("web", { app: "web" })],
        error: "",
        truncated: true,
      },
    }).stages[2].state,
  ).toBe("unknown")
})

it("PodMonitor also targets unready Pods, and does not count finished ones", () => {
  const monitor = monitorOf({
    apiVersion: "monitoring.coreos.com/v1",
    kind: "PodMonitor",
    metadata: { uid: "p", namespace: "shop", name: "web" },
    spec: {
      selector: {},
      podMetricsEndpoints: [{ portNumber: 8080 }, { port: "admin" }],
    },
  }) as NonNullable<ReturnType<typeof monitorOf>>
  const prometheuses = [
    {
      kind: "Prometheus" as const,
      ...listed(prometheus({ podMonitorSelector: {} })),
    },
  ]
  const chain = run({
    monitor,
    prometheuses,
    candidates: listed(pod("pending", "Pending"), pod("done", "Succeeded")),
  })
  expect(chain.stages[1].items.map(({ label }) => label)).toEqual([
    "Pod/pending in shop",
  ])
  expect(chain.stages[2].items.map(({ state }) => state)).toEqual([
    "done",
    "failed",
  ])
  // Called by the field names written in the manifest.
  expect(chain.stages[2].items.map(({ label }) => label)).toEqual([
    "portNumber 8080",
    "port admin",
  ])
})

it("does not handle same-named kinds outside monitoring.coreos.com", () => {
  expect(
    monitorOf({ apiVersion: "example.com/v1", kind: "ServiceMonitor" }),
  ).toBeNull()
})

const DENIED: Listed = { items: null, error: "denied", truncated: false }

it("if Prometheus is merely unreadable, does not say stopped, and shows the later failed stage", () => {
  const prometheuses = [{ kind: "Prometheus" as const, ...DENIED }]
  const fine = run({ prometheuses })
  expect(fine.stages.map(({ state }) => state)).toEqual([
    "unknown",
    "done",
    "done",
  ])
  expect(fine.stuck).toBeNull()
  expect(
    run({
      prometheuses,
      monitor: serviceMonitor({ endpoints: [{ port: "web" }] }),
    }).stuck,
  ).toBe("port")
})

it("if Services cannot be read, shows that the port stage cannot be decided either", () => {
  const chain = run({ candidates: DENIED })
  expect(chain.stages[2]).toMatchObject({
    state: "unknown",
    text: "Depends on the Service, which could not be determined",
  })
  expect(chain.stuck).toBeNull()
})

it("when only some Prometheus ignore namespaceSelector, says which targets are counted", () => {
  const ignoring = prometheus({
    serviceMonitorSelector: {},
    ignoreNamespaceSelectors: true,
  })
  const notes = (...prometheuses: unknown[]) =>
    run({
      prometheuses: [
        {
          kind: "Prometheus",
          ...listed(
            prometheus({ serviceMonitorSelector: {} }),
            ...prometheuses,
          ),
        },
      ],
    }).stages[1].notes
  expect(notes(ignoring)).toEqual([
    "Prometheus/main ignores namespaceSelector. For it, only the matches in namespace shop count.",
  ])
  expect(notes(ignoring, ignoring)[0]).toContain(
    "ignore namespaceSelector. For them,",
  )
})
