import { act, renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import {
  item,
  runningPod,
  service,
  sliceKind,
  traceCluster,
} from "@/adapter/in/hooks/tests/trace-cluster"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import {
  type RouteTestStart,
  useRouteTestWork,
} from "@/adapter/in/hooks/useRouteTestWork"
import { GATEWAY_KIND, HTTP_ROUTE_KIND } from "@/domain/gateway-api"
import { INGRESS_KIND, type ResourceKind } from "@/domain/resource"
import type { RouteOutcome } from "@/domain/route-test"
import type { ClusterApi } from "@/port/cluster-api"

const web = runningPod("shop/web-1", { app: "web" }, "10.0.0.1")
const backend = service(
  "shop/web",
  {
    clusterIP: "10.43.0.5",
    selector: { app: "web" },
    ports: [{ name: "http", port: 80, targetPort: 8080 }],
  },
  [web],
  [{ name: "http", port: 8080, protocol: "TCP" }],
)
const ingress = item(
  "Ingress",
  "shop/web",
  { status: { loadBalancer: { ingress: [{ ip: "192.0.2.7" }] } } },
  { uid: "i" },
)
const start: RouteTestStart = {
  scheme: "https",
  host: "shop.example.com",
  path: "/",
  backend: { namespace: "shop", service: "web", port: "http" },
  parent: null,
}
const answered = (status: number): RouteOutcome => ({
  kind: "answered",
  status,
  answerMs: 5,
  resolved: null,
  headers: [{ name: "server", value: "nginx" }],
  redirect: null,
  certificate: null,
})

function setup(
  object: unknown = ingress,
  kind: ResourceKind = INGRESS_KIND,
  routeTest = start,
  extra: Parameters<typeof traceCluster>[0] = [],
) {
  const { api } = traceCluster([web, ...backend, ...extra])
  const answers: ((outcome: RouteOutcome | null) => void)[] = []
  const testRoute = vi.fn<ClusterApi["testRoute"]>(
    () =>
      new Promise((resolve) => {
        answers.push(resolve)
      }),
  )
  const { result } = renderHook(() =>
    useRouteTestWork({
      api: { ...api, testRoute },
      connectionId: "c",
      connectionName: "dev",
      target: { kind, namespace: "shop", name: "web" },
      object,
      open: "routeTest",
      active: true,
      kinds: [sliceKind, GATEWAY_KIND],
      kindList: { unread: false, error: "", failed: [] },
      brief: (reason: string) => reason,
      routeTest,
    } as unknown as DetailWorkContext),
  )
  return { result, testRoute, answers }
}

it("reads the entry address and Pods, shows every request to send, and sends nothing until pressed", async () => {
  const { result, testRoute } = setup()
  expect(result.current?.blocked).toContain("being read")
  await waitFor(() => expect(result.current?.plan).toHaveLength(2))
  expect(result.current?.plan).toMatchObject([
    {
      request: "GET https://shop.example.com/",
      to: "192.0.2.7:443, from this computer",
    },
    {
      request: "GET http://shop.example.com/",
      to: "pod web-1:8080, through the API server",
    },
  ])
  expect(testRoute).not.toHaveBeenCalled()
})

it("sends once to each, shows them in arrival order, and cannot send again while waiting", async () => {
  const { result, testRoute, answers } = setup()
  await waitFor(() => expect(result.current?.blocked).toBeNull())
  act(() => result.current?.onSend())
  act(() => result.current?.onSend())
  expect(testRoute).toHaveBeenCalledTimes(2)
  expect(result.current?.sending).toBe(true)
  expect(result.current?.rows?.map(({ state }) => state)).toEqual([
    "running",
    "running",
  ])
  await act(async () => answers[1](answered(200)))
  expect(result.current?.rows?.map(({ result }) => result)).toEqual([
    "",
    "200 OK",
  ])
  expect(result.current?.sending).toBe(true)
  await act(async () => answers[0]({ kind: "unreachable" }))
  expect(result.current?.rows?.[0].result).toBe(
    "Not reachable from this computer",
  )
  expect(result.current?.sending).toBe(false)
  expect(
    testRoute.mock.calls.map(([, context, , via]) => [context, via]),
  ).toEqual([
    ["dev", { kind: "entry", address: "192.0.2.7", port: 443 }],
    [
      "dev",
      {
        kind: "pod",
        namespace: "shop",
        pod: "web-1",
        uid: "uid-shop/web-1",
        port: 8080,
      },
    ],
  ])
  // When the destination changes, the previous result is not kept.
  act(() => result.current?.onPathChange("/x"))
  expect(result.current?.rows).toBeNull()
})

it("adds on cancel that it may have been sent", async () => {
  const { result, testRoute, answers } = setup()
  await waitFor(() => expect(result.current?.blocked).toBeNull())
  act(() => result.current?.onPodChange(""))
  act(() => result.current?.onSend())
  expect(testRoute).toHaveBeenCalledTimes(1)
  act(() => result.current?.onCancel())
  expect(testRoute.mock.calls[0][4].aborted).toBe(true)
  await act(async () => answers[0](null))
  expect(result.current?.rows?.[0]).toMatchObject({
    state: "notRun",
    evidence: ["The request may already have been sent."],
  })
})

it("for an HTTPRoute, uses the parent Gateway's address and listener port", async () => {
  const gateway = item(
    "Gateway",
    "infra/gw",
    {
      spec: {
        listeners: [
          {
            name: "web",
            port: 8443,
            protocol: "HTTPS",
            allowedRoutes: { namespaces: { from: "All" } },
          },
        ],
      },
      status: { addresses: [{ value: "192.0.2.8" }] },
    },
    { uid: "g" },
  )
  const route = item(
    "HTTPRoute",
    "shop/web",
    {
      spec: {
        parentRefs: [{ name: "gw", namespace: "infra" }],
        rules: [{ backendRefs: [{ name: "web", port: 80 }] }],
      },
    },
    { uid: "r" },
  )
  const { result } = setup(
    route,
    HTTP_ROUTE_KIND,
    {
      scheme: null,
      host: "shop.example.com",
      path: "/",
      backend: null,
      parent: {
        kind: "Gateway",
        namespace: "infra",
        name: "gw",
        section: "",
        port: null,
      },
    },
    [gateway],
  )
  await waitFor(() => expect(result.current?.plan).toHaveLength(2))
  expect(result.current?.plan[0]).toMatchObject({
    request: "GET https://shop.example.com:8443/",
    to: "192.0.2.8:8443, from this computer",
  })
})

it("when there is no address or Pod, reports why it cannot send and what to enter", async () => {
  const { result } = setup({ ...ingress, status: {} }, INGRESS_KIND, {
    ...start,
    backend: { namespace: "shop", service: "nope", port: 80 },
  })
  await waitFor(() =>
    expect(result.current?.blocked).toBe(
      "Choose an entry point or a pod first",
    ),
  )
  expect(result.current?.notes.join(" ")).toContain(
    "There is no Service nope in shop.",
  )
  expect(result.current?.notes.join(" ")).toContain("no address in its status")
})
