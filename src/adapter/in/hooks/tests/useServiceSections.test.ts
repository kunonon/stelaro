import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useAppliedPolicies } from "@/adapter/in/hooks/useAppliedPolicies"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useIngressRoutes } from "@/adapter/in/hooks/useIngressRoutes"
import { useServiceEndpoints } from "@/adapter/in/hooks/useServiceEndpoints"
import {
  INGRESS_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceRef,
  SERVICE_KIND,
} from "@/domain/resource"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const kindOf = (group: string, kind: string, plural: string): ResourceKind => ({
  group,
  version: "v1",
  plural,
  kind,
  namespaced: true,
  label: kind,
})
const KINDS = [
  ...RESOURCE_KINDS,
  kindOf("discovery.k8s.io", "EndpointSlice", "endpointslices"),
  kindOf("policy", "PodDisruptionBudget", "poddisruptionbudgets"),
  kindOf("autoscaling", "HorizontalPodAutoscaler", "horizontalpodautoscalers"),
]
const READ = { unread: false, error: "", failed: [] }

const table = (objects: unknown[], truncated = false) => ({
  kind: "read",
  readAt: 1,
  table: {
    columns: ["Name", "Ready", "Status"],
    truncated,
    rows: objects.map((object) => {
      const { name } = (object as { metadata: { name: string } }).metadata
      return {
        key: name,
        name,
        namespace: "shop",
        cells: [name, "1/1", "Running"],
        object,
      }
    }),
  },
})
const refused = (error: string, code = 403) => ({
  kind: "refused",
  code,
  error,
  retryable: code >= 500,
})

const service = (name: string, spec: object = {}) => ({
  apiVersion: "v1",
  kind: "Service",
  metadata: { name, namespace: "shop", uid: `uid-${name}` },
  spec: {
    selector: { app: "web" },
    ports: [{ port: 80, targetPort: "http" }],
    ...spec,
  },
})
const pod = (name: string, replicaSet?: string) => ({
  metadata: {
    name,
    uid: `uid-${name}`,
    labels: { app: "web" },
    ownerReferences: replicaSet && [
      {
        apiVersion: "apps/v1",
        kind: "ReplicaSet",
        name: replicaSet,
        uid: `uid-${replicaSet}`,
        controller: true,
      },
    ],
  },
  spec: { containers: [{ ports: [{ name: "http", containerPort: 80 }] }] },
  status: { phase: "Running", podIP: "10.0.0.1" },
})
const replicaSet = (name: string) => ({
  metadata: {
    name,
    uid: `uid-${name}`,
    ownerReferences: [
      {
        apiVersion: "apps/v1",
        kind: "Deployment",
        name: "web",
        uid: "uid-web",
        controller: true,
      },
    ],
  },
})
const slice = (serviceName: string, pods: string[]) => ({
  metadata: {
    name: `${serviceName}-x`,
    labels: { "kubernetes.io/service-name": serviceName },
  },
  ports: [{ name: "", port: 80, protocol: "TCP" }],
  endpoints: pods.map((name) => ({
    addresses: ["10.0.0.1"],
    conditions: { ready: true },
    targetRef: { kind: "Pod", name, uid: `uid-${name}` },
  })),
})

type Answers = Record<string, unknown>
// Port that returns responses per plural. Responses may be swapped during a test.
function fake(answers: Answers) {
  const reads: string[] = []
  const api = {
    readObjects: async (
      _: string,
      kind: ResourceKind,
      { labelSelector }: { labelSelector?: string },
    ) => {
      reads.push(`${kind.plural}${labelSelector ? `?${labelSelector}` : ""}`)
      return answers[kind.plural] ?? table([])
    },
    readObject: async (_: string, { kind, name }: ResourceRef) => {
      reads.push(`${kind.plural}/${name}`)
      return answers[`${kind.plural}/${name}`] ?? refused("not found", 404)
    },
  }
  const take = () => reads.splice(0)
  return { api, take }
}
const contextOf = (
  api: object,
  kind: ResourceKind,
  object: unknown,
  rest: Partial<DetailContext> = {},
) =>
  ({
    api,
    connectionId: "c1",
    target: {
      kind,
      namespace: "shop",
      name: (object as { metadata: { name: string } }).metadata.name,
    },
    kinds: KINDS,
    kindList: READ,
    object,
    live: true,
    reconnects: 0,
    created: [],
    refusals: new Map(),
    isOpen: (_: string, initially = false) => initially,
    brief: (reason: string) => reason,
    ...rest,
  }) as unknown as DetailContext

// The schedule after finishing reading is made after re-rendering, so advances 5 seconds at a time.
const wait = async (ms = 0) => {
  await act(() => vi.advanceTimersByTimeAsync(0))
  for (let passed = 0; passed < ms; passed += 5_000)
    await act(() => vi.advanceTimersByTimeAsync(5_000))
}
const states = (hook: { current: ReturnType<typeof useServiceEndpoints> }) =>
  hook.current?.endpoints.backends.map(({ target, state }) => [
    target?.name,
    state,
  ])

it("reads a Service's EndpointSlices and Pods every 10s and ReplicaSets every 60s, not while they are not shown", async () => {
  const { api, take } = fake({
    endpointslices: table([slice("web", ["a"])]),
    pods: table([pod("a", "web-1")]),
    replicasets: table([replicaSet("web-1")]),
  })
  const context = contextOf(api, SERVICE_KIND, service("web"))
  const { result, rerender } = renderHook(useServiceEndpoints, {
    initialProps: context,
  })
  expect(result.current?.endpoints.loading).toBe(true)
  await wait()
  await wait()
  expect(take()).toEqual([
    "endpointslices?kubernetes.io/service-name=web",
    "pods?app=web",
    "replicasets?app=web",
  ])
  expect(states(result)).toEqual([["a", "Ready"]])
  expect(result.current?.endpoints.ports[0].ready).toBe("1 of 1")
  expect(
    result.current?.workloads?.rows.map(({ target }) => target.name),
  ).toEqual(["web"])

  await wait(50_000)
  const within = take()
  expect(within.filter((url) => url.startsWith("pods"))).toHaveLength(5)
  expect(within.filter((url) => url.startsWith("endpoint"))).toHaveLength(5)
  expect(within.filter((url) => url.startsWith("replica"))).toHaveLength(0)
  await wait(10_000)
  expect(take()).toContain("replicasets?app=web")

  rerender({ ...context, live: false })
  await wait(120_000)
  expect(take()).toEqual([])
})

it("re-reads only once without waiting for the interval when a Pod of an unknown ReplicaSet appears", async () => {
  const answers: Answers = {
    endpointslices: table([slice("web", ["a"])]),
    pods: table([pod("a", "web-1")]),
    replicasets: table([replicaSet("web-1")]),
  }
  const { api, take } = fake(answers)
  const { result } = renderHook(useServiceEndpoints, {
    initialProps: contextOf(api, SERVICE_KIND, service("web")),
  })
  await wait()
  await wait()
  take()
  answers.pods = table([pod("a", "web-1"), pod("b", "web-2")])
  await wait(10_000)
  await wait()
  expect(take().filter((url) => url.startsWith("replica"))).toHaveLength(1)
  // If the owner is unknown even after reading, shows it as the ReplicaSet and does not keep
  // requesting.
  expect(
    result.current?.workloads?.rows.map(({ target }) => target.kind),
  ).toEqual(["Deployment", "ReplicaSet"])
  await wait(20_000)
  expect(take().filter((url) => url.startsWith("replica"))).toHaveLength(0)
})

it("keeps reading Pods when only EndpointSlices cannot be read, and Refresh re-reads both", async () => {
  const answers: Answers = {
    endpointslices: refused("slices are forbidden"),
    pods: table([pod("a")]),
  }
  const { api, take } = fake(answers)
  const { result } = renderHook(useServiceEndpoints, {
    initialProps: contextOf(api, SERVICE_KIND, service("web")),
  })
  await wait()
  expect(states(result)).toEqual([["a", "Unknown"]])
  expect(result.current?.endpoints).toMatchObject({
    loading: false,
    sliceError: "slices are forbidden",
    ports: [{ ready: "—" }],
  })
  take()
  await wait(30_000)
  expect(take()).toEqual(["pods?app=web", "pods?app=web", "pods?app=web"])

  answers.endpointslices = table([slice("web", ["a"])])
  act(() => result.current?.refresh())
  await wait()
  expect(take()).toHaveLength(2)
  expect(states(result)).toEqual([["a", "Ready"]])
})

it("does not show previous endpoints as the current state when a re-read fails", async () => {
  const answers: Answers = {
    endpointslices: table([slice("web", ["a", "b"])]),
    pods: table([pod("a"), pod("b")]),
  }
  const { api } = fake(answers)
  const { result } = renderHook(useServiceEndpoints, {
    initialProps: contextOf(api, SERVICE_KIND, service("web")),
  })
  await wait()
  answers.pods = refused("timeout", 504)
  await wait(10_000)
  // The number of targets keeps being shown, with no denominator.
  expect(result.current?.endpoints.ports[0].ready).toBe("2")
  expect(result.current?.endpoints.podsError).toBe("timeout")
  expect(result.current?.workloads).toMatchObject({
    rows: [],
    podsError: "timeout",
    loading: false,
  })
  // Does not stop on a temporary failure; recovers on the next round.
  answers.pods = table([pod("a"), pod("b")])
  await wait(10_000)
  expect(result.current?.endpoints.ports[0].ready).toBe("2 of 2")
})

const opened =
  (...ids: string[]) =>
  (id: string) =>
    ids.includes(id)

it("leaves no previous state in the heading of a closed section that is not being read", async () => {
  const answers: Answers = {
    endpointslices: table([slice("web", ["a"])]),
    pods: table([pod("a")]),
  }
  const { api, take } = fake(answers)
  const context = contextOf(api, SERVICE_KIND, service("web"))
  const { result, rerender } = renderHook(useServiceEndpoints, {
    initialProps: context,
  })
  await wait()
  expect(result.current?.endpoints.summary).toBe("1 ready")
  expect(result.current?.workloads).toMatchObject({ summary: "1" })

  answers.endpointslices = table([slice("web", [])])
  await wait(10_000)
  expect(result.current?.endpoints.problem).toBe("No ready endpoints")
  rerender({ ...context, isOpen: opened("workloads") })
  expect(result.current?.endpoints).toMatchObject({ summary: "", problem: "" })
  expect(result.current?.workloads).toMatchObject({ summary: "1" })

  // When both are closed, Pods are not read either. The section remains and can be reopened.
  rerender({ ...context, isOpen: opened() })
  take()
  await wait(60_000)
  expect(take()).toEqual([])
  expect(result.current?.workloads).toMatchObject({
    rows: [],
    summary: undefined,
    podsError: "",
  })

  // When it is known that no Pods match, Selected workloads is not shown.
  answers.pods = table([])
  rerender(context)
  await wait(10_000)
  expect(result.current?.workloads).toBeNull()
})

it("shows neither a warning nor a closed-heading count when some ReplicaSet is not traced up to its owner", async () => {
  const bare = pod("b", "web-2")
  bare.spec.containers = []
  const answers: Answers = {
    endpointslices: table([slice("web", ["a", "b"])]),
    pods: table([pod("a", "web-1"), bare]),
    replicasets: refused("forbidden"),
  }
  const { api } = fake(answers)
  const object = service("web", { ports: [{ port: 80, targetPort: 80 }] })
  const context = contextOf(api, SERVICE_KIND, object)
  const { result, rerender } = renderHook(useServiceEndpoints, {
    initialProps: context,
  })
  await wait()
  await wait()
  expect(result.current?.workloads).toMatchObject({
    rows: [{ pods: 1 }, { pods: 1 }],
    cautions: [],
    summary: undefined,
    ownersError: "forbidden",
  })
  // If the owner can be read, they merge into one Deployment.
  answers.replicasets = table([replicaSet("web-1"), replicaSet("web-2")])
  act(() => result.current?.refresh())
  await wait()
  await wait()
  expect(result.current?.workloads).toMatchObject({
    rows: [{ pods: 2 }],
    summary: "1",
  })
  rerender({ ...context, isOpen: opened("endpoints") })
  expect(result.current?.workloads).toMatchObject({ summary: "1" })
})

it("reads every 30 seconds for a Service with many matching Pods", async () => {
  const names = Array.from({ length: 1001 }, (_, at) => `p${at}`)
  const { api, take } = fake({
    endpointslices: table([slice("web", names)]),
    pods: table(names.map((name) => pod(name))),
  })
  renderHook(useServiceEndpoints, {
    initialProps: contextOf(api, SERVICE_KIND, service("web")),
  })
  await wait()
  expect(take()).toHaveLength(2)
  await wait(25_000)
  expect(take()).toEqual([])
  await wait(5_000)
  expect(take()).toHaveLength(2)
})

it("does not resend a refused list when another Service is opened, and resends on Refresh and reconnect", async () => {
  const { api, take } = fake({
    endpointslices: refused("no slices"),
    pods: refused("no pods"),
  })
  const context = contextOf(api, SERVICE_KIND, service("web"))
  const { result, rerender } = renderHook(useServiceEndpoints, {
    initialProps: context,
  })
  await wait()
  expect(take()).toHaveLength(2)
  const other = contextOf(api, SERVICE_KIND, service("api"), {
    refusals: context.refusals,
  })
  rerender(other)
  await wait()
  expect(take()).toEqual([])
  expect(result.current?.endpoints.podsError).toBe(
    "no pods. Not retried automatically. Use Refresh to try again.",
  )
  act(() => result.current?.refresh())
  await wait()
  expect(take()).toHaveLength(2)
  rerender({ ...other, reconnects: 1 })
  await wait()
  expect(take()).toHaveLength(2)
})

it("reads nothing for ExternalName, no Pods without a selector, and returns null for other kinds", async () => {
  const { api, take } = fake({})
  const { result, rerender } = renderHook(useServiceEndpoints, {
    initialProps: contextOf(
      api,
      SERVICE_KIND,
      service("db", { type: "ExternalName", externalName: "db.example" }),
    ),
  })
  await wait()
  expect(take()).toEqual([])
  expect(result.current?.endpoints).toMatchObject({
    external: "db.example",
    loading: false,
  })
  rerender(
    contextOf(api, SERVICE_KIND, service("manual", { selector: undefined })),
  )
  await wait()
  expect(take()).toEqual(["endpointslices?kubernetes.io/service-name=manual"])
  expect(result.current?.endpoints.loading).toBe(false)
  // CRD with the same kind name (Knative's Service).
  rerender(
    contextOf(
      api,
      kindOf("serving.knative.dev", "Service", "services"),
      service("web"),
    ),
  )
  await wait()
  expect(take()).toEqual([])
  expect(result.current).toBeNull()
})

it("shows a reason without sending requests if the EndpointSlice kind is not found, and is loading while waiting for the list", async () => {
  const { api, take } = fake({ pods: table([pod("a")]) })
  const missing = { kinds: RESOURCE_KINDS }
  const { result, rerender } = renderHook(useServiceEndpoints, {
    initialProps: contextOf(api, SERVICE_KIND, service("web"), {
      ...missing,
      kindList: { unread: true, error: "", failed: [] },
    }),
  })
  await wait()
  expect(result.current?.endpoints).toMatchObject({
    loading: true,
    sliceError: "",
  })
  rerender(contextOf(api, SERVICE_KIND, service("web"), missing))
  await wait()
  expect(result.current?.endpoints).toMatchObject({
    loading: false,
    sliceError: "the cluster does not list the kind EndpointSlice",
  })
  expect(take()).toEqual(["pods?app=web"])
})

const ingress = (...names: string[]) => ({
  metadata: { name: "site", namespace: "shop", uid: "uid-site" },
  spec: {
    rules: names.map((name) => ({
      host: `${name}.example`,
      http: {
        paths: [
          {
            path: "/",
            pathType: "Prefix",
            backend: { service: { name, port: { number: 80 } } },
          },
        ],
      },
    })),
  },
})
const routes = (hook: { current: ReturnType<typeof useIngressRoutes> }) =>
  hook.current?.rows.map(({ status }) => status?.text)

it("reads an Ingress's targets once on open, re-reads when they change, and does not call them missing until read", async () => {
  const { api, take } = fake({
    "services/web": { kind: "read", readAt: 1, object: service("web") },
    "services/api": { kind: "read", readAt: 1, object: service("api") },
    endpointslices: table([slice("web", ["a", "b"])]),
  })
  const context = contextOf(api, INGRESS_KIND, ingress("web", "gone"))
  const { result, rerender } = renderHook(useIngressRoutes, {
    initialProps: context,
  })
  expect(routes(result)).toEqual(["Checking…", "Checking…"])
  await wait()
  expect(take()).toEqual([
    "services/gone",
    "services/web",
    "endpointslices?kubernetes.io/service-name in (gone,web)",
  ])
  expect(routes(result)).toEqual(["2 of 2", "Service not found"])
  expect(result.current?.problem).toBe("1 route has a problem")
  // While closed, no problems without a read time are left in the heading.
  rerender({ ...context, isOpen: () => false })
  expect(result.current?.problem).toBe("")
  rerender(context)
  await wait()
  expect(result.current?.problem).toBe("1 route has a problem")
  take()
  // Does not read even when the 10-second object re-read brings a new object with the same targets.
  rerender({ ...context, object: ingress("web", "gone") })
  await wait(120_000)
  expect(take()).toEqual([])

  rerender({ ...context, object: ingress("web", "api") })
  expect(routes(result)).toEqual(["Checking…", "Checking…"])
  await wait()
  expect(take()).toHaveLength(3)
  expect(routes(result)).toEqual(["2 of 2", "0 ready endpoints"])
})

it("shows a reason it cannot be decided when the Service or EndpointSlices cannot be read", async () => {
  const answers: Answers = {
    "services/web": refused("services is forbidden"),
    "services/api": { kind: "read", readAt: 1, object: service("api") },
    endpointslices: refused("slices are forbidden"),
  }
  const { api } = fake(answers)
  const { result } = renderHook(useIngressRoutes, {
    initialProps: contextOf(api, INGRESS_KIND, ingress("web", "api")),
  })
  await wait()
  expect(result.current?.rows.map(({ status }) => status)).toEqual([
    {
      text: "Cannot be determined",
      problem: false,
      reason: "services is forbidden",
    },
    {
      text: "Cannot be determined",
      problem: false,
      reason: "slices are forbidden",
    },
  ])
  expect(result.current?.problem).toBe("")
})

const DEPLOYMENT = RESOURCE_KINDS.find(
  ({ kind }) => kind === "Deployment",
) as ResourceKind
const deployment = (name = "web") => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name, namespace: "shop", uid: `uid-${name}` },
  spec: { template: { metadata: { labels: { app: "web" } } } },
})

it("re-reads what is in effect after a Service is created in this tab", async () => {
  const { api, take } = fake({
    services: table([]),
    horizontalpodautoscalers: table([]),
    poddisruptionbudgets: table([]),
    networkpolicies: table([]),
  })
  const context = contextOf(api, DEPLOYMENT, deployment())
  const { rerender } = renderHook(useAppliedPolicies, {
    initialProps: context,
  })
  await wait()
  take()
  rerender({ ...context, created: [{ target: null, snapshot: "" }] })
  await wait()
  expect(take()).toContain("services")
})

it("reads the 4 kinds in effect on a workload every 60 seconds, marking only unreadable kinds Can't read", async () => {
  const { api, take } = fake({
    services: table([service("web")]),
    horizontalpodautoscalers: table([
      {
        metadata: { name: "web" },
        spec: {
          minReplicas: 1,
          maxReplicas: 3,
          scaleTargetRef: {
            apiVersion: "apps/v1",
            kind: "Deployment",
            name: "web",
          },
        },
        status: { currentReplicas: 2 },
      },
    ]),
    poddisruptionbudgets: refused("budgets are forbidden"),
    networkpolicies: table([
      { metadata: { name: "deny" }, spec: { podSelector: {} } },
    ]),
  })
  const context = contextOf(api, DEPLOYMENT, deployment())
  const { result, rerender } = renderHook(useAppliedPolicies, {
    initialProps: context,
  })
  expect(result.current?.loading).toBe(true)
  await wait()
  // Only one request reads the HPA.
  expect(take().sort()).toEqual([
    "horizontalpodautoscalers",
    "networkpolicies",
    "poddisruptionbudgets",
    "services",
  ])
  expect(result.current?.lines.map(({ target }) => target.kind)).toEqual([
    "Service",
    "HorizontalPodAutoscaler",
    "NetworkPolicy",
  ])
  expect(result.current).toMatchObject({
    loading: false,
    unread: ["Can't read PodDisruptionBudgets: budgets are forbidden"],
  })
  await wait(60_000)
  expect(take()).toHaveLength(3)

  // Opening another workload does not resend refused kinds. Readable kinds are also not re-read in
  // the same namespace.
  rerender({
    ...context,
    object: deployment("api"),
    target: { ...context.target, name: "api" },
  })
  await wait()
  expect(take()).toEqual([])
  act(() => result.current?.refresh())
  await wait()
  expect(take()).toHaveLength(4)
})

it("for ReplicaSets and Jobs, does not read until the section is opened; not shown for Pods and CronJobs", async () => {
  const { api, take } = fake({})
  const kind = (name: string) =>
    RESOURCE_KINDS.find(({ kind }) => kind === name) as ResourceKind
  const { result, rerender } = renderHook(useAppliedPolicies, {
    initialProps: contextOf(api, kind("ReplicaSet"), deployment()),
  })
  await wait()
  expect(take()).toEqual([])
  expect(result.current?.initiallyOpen).toBe(false)
  rerender(
    contextOf(api, kind("ReplicaSet"), deployment(), { isOpen: () => true }),
  )
  await wait()
  expect(take()).toHaveLength(4)
  for (const name of ["Pod", "CronJob"]) {
    rerender(contextOf(api, kind(name), deployment(), { isOpen: () => true }))
    expect(result.current).toBeNull()
  }
})

it("reads only the HPA for a workload without a template", async () => {
  const { api, take } = fake({})
  const { result } = renderHook(useAppliedPolicies, {
    initialProps: contextOf(
      api,
      kindOf("argoproj.io", "Rollout", "rollouts"),
      { ...deployment(), spec: { workloadRef: { name: "web" } } },
      { isOpen: () => true },
    ),
  })
  await wait()
  expect(take()).toEqual(["horizontalpodautoscalers"])
  expect(result.current).toMatchObject({ unmatched: true, loading: false })
})
