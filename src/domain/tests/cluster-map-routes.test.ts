import { expect, it } from "vitest"
import {
  allRefused,
  buildClusterMap,
  type ClusterMapData,
  filterMap,
  type MapObject,
  readGaps,
  refOf,
  rowsOf,
} from "@/domain/cluster-map"
import { NO_MAP_FILTER } from "@/domain/map-filter"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

// A Gateway API route of the map.

const object = (
  kind: string,
  namespace: string,
  name: string,
  spec: unknown,
  status?: unknown,
): MapObject => ({
  kind,
  metadata: { name, namespace, uid: `${kind}/${namespace}/${name}` },
  spec,
  status,
})
const service = (namespace: string, name: string, app = name) =>
  object("Service", namespace, name, {
    selector: { app },
    ports: [{ port: 80 }],
  })
const pod = (namespace: string, app: string, extra: object = {}) =>
  mapPod(namespace, app, { labels: { app }, ...extra })
const GATEWAY = object("Gateway", "infra", "gw", {
  listeners: [
    {
      name: "https",
      port: 443,
      protocol: "HTTPS",
      hostname: "*.example.com",
      allowedRoutes: { namespaces: { from: "All" } },
    },
  ],
})
const PARENT = { name: "gw", namespace: "infra" }
const denied = (type: string, reason: string) => ({
  parents: [
    { parentRef: PARENT, conditions: [{ type, status: "False", reason }] },
  ],
})
const route = (
  name: string,
  spec: object,
  status?: unknown,
  kind = "HTTPRoute",
  namespace = "shop",
) => object(kind, namespace, name, { parentRefs: [PARENT], ...spec }, status)
const to = (...backendRefs: object[]) => ({ rules: [{ backendRefs }] })

const map = (routes: MapObject[], parts: Partial<ClusterMapData> = {}) =>
  buildClusterMap(
    data({
      pods: [pod("shop", "web")],
      services: [service("shop", "web")],
      gatewayApi: { routes, gateways: [GATEWAY], listenerSets: [] },
      ...parts,
    }),
  )
const cardOf = (model: ReturnType<typeof buildClusterMap>, name = "shop") =>
  model.namespaces.find((namespace) => namespace.name === name)
const looseOf = (model: ReturnType<typeof buildClusterMap>) =>
  model.namespaces.flatMap(({ loose }) =>
    loose
      .filter(({ kind }) => kind.endsWith("Route"))
      .map(({ name, note, warning }) => [name, note, warning]),
  )
const routesOf = (model: ReturnType<typeof buildClusterMap>, name = "shop") =>
  cardOf(model, name)?.workloads[0].services[0].routes ?? []

it("lists Routes under their target Service with host and parent Gateway", () => {
  const model = map([
    route("web", { hostnames: ["shop.example.com"], ...to({ name: "web" }) }),
    route("calls", to({ name: "web" }), undefined, "GRPCRoute"),
  ])
  expect(model.gatewayApi).toBe(true)
  expect(routesOf(model)).toMatchObject([
    {
      kind: "HTTPRoute",
      name: "web",
      hostText: "shop.example.com",
      parents: ["infra/gw"],
      note: "",
      warning: false,
    },
    // If hostnames is omitted, it inherits the host of the parent listener.
    { kind: "GRPCRoute", name: "calls", hostText: "*.example.com" },
  ])
  expect(looseOf(model)).toEqual([])
  const card = cardOf(model)
  expect(card && rowsOf(card).map(({ type }) => type)).toEqual([
    "workload",
    "service",
    "route",
    "route",
  ])
})

it("shows a Route that sends to a Service in another namespace under that Service", () => {
  const model = map([route("web", to({ name: "api", namespace: "backend" }))], {
    pods: [pod("backend", "api")],
    services: [service("backend", "api")],
  })
  expect(routesOf(model, "backend")).toMatchObject([
    { namespace: "shop", name: "web" },
  ])
})

it("warns on a Route with no target Service or Pod, and on a Route not accepted", () => {
  const model = map(
    [
      route("missing", to({ name: "gone" })),
      route("empty", to({ name: "idle" })),
      route(
        "denied",
        to({ name: "web" }),
        denied("Accepted", "NotAllowedByListeners"),
      ),
      route(
        "refs",
        to({ name: "web" }),
        denied("ResolvedRefs", "RefNotPermitted"),
      ),
    ],
    { services: [service("shop", "web"), service("shop", "idle")] },
  )
  expect(looseOf(model)).toEqual([
    ["missing", "→ gone (service not found)", true],
    ["empty", "→ idle (no pods behind it)", true],
  ])
  expect(
    routesOf(model).map(({ name, note, warning }) => [name, note, warning]),
  ).toEqual([
    ["denied", "not accepted by infra/gw: NotAllowedByListeners", true],
    ["refs", "references not resolved: RefNotPermitted", true],
  ])
})

it("redirect-only Routes, Routes to other than Services and mesh Routes are not warnings", () => {
  const model = map([
    route("redirect", { rules: [{ filters: [{ type: "RequestRedirect" }] }] }),
    route(
      "pool",
      to({ group: "example.com", kind: "InferencePool", name: "llm" }),
    ),
    route("mesh", {
      parentRefs: [{ group: "", kind: "Service", name: "web" }],
      ...to({ name: "web" }),
    }),
    route("none", { rules: [{}] }),
  ])
  expect(looseOf(model)).toEqual([
    ["redirect", "redirect only", false],
    ["pool", "→ InferencePool llm (not a Service)", false],
    ["mesh", "mesh route for Service web", false],
    ["none", "no backend", false],
  ])
  // Mesh routes are not listed with entry points from outside.
  expect(routesOf(model)).toEqual([])
})

it("not being accepted is a warning even for a redirect-only Route", () => {
  expect(
    looseOf(
      map([
        route(
          "redirect",
          { rules: [{ filters: [{ type: "RequestRedirect" }] }] },
          denied("Accepted", "NoMatchingParent"),
        ),
      ]),
    ),
  ).toEqual([
    [
      "redirect",
      "redirect only; not accepted by infra/gw: NoMatchingParent",
      true,
    ],
  ])
})

it("a narrowed map does not say Services and Gateways of unread namespaces are absent", () => {
  const model = map(
    [
      route("web", to({ name: "web" }, { name: "api", namespace: "backend" })),
      route("own", to({ name: "gone" })),
    ],
    {
      scope: "shop",
      gatewayApi: {
        routes: [
          route(
            "web",
            to({ name: "web" }, { name: "api", namespace: "backend" }),
          ),
          route("own", to({ name: "gone" })),
        ],
        gateways: [],
        listenerSets: [],
      },
    },
  )
  expect(routesOf(model)).toMatchObject([
    {
      hostText: "host not read",
      parents: ["infra/gw (not loaded)"],
      warning: false,
    },
  ])
  expect(looseOf(model)).toEqual([
    ["web", "→ backend/api (namespace not loaded)", false],
    // What is not in the namespace read can be said to be absent.
    ["own", "→ gone (service not found)", true],
  ])
})

it("does not decide host when Gateways are unreadable or cut off at the limit", () => {
  const routes = [route("web", to({ name: "web" }))]
  const gatewayApi = { routes, gateways: [], listenerSets: [] }
  const texts = (parts: Partial<ClusterMapData>) =>
    routesOf(map(routes, { gatewayApi, ...parts })).map(
      ({ hostText, parents }) => [hostText, ...parents],
    )
  expect(
    texts({ failed: [{ kind: "Gateway", reason: "denied", partial: false }] }),
  ).toEqual([["host not read", "infra/gw (not loaded)"]])
  expect(texts({ truncated: ["Gateway"] })).toEqual([
    ["host not read", "infra/gw (not loaded)"],
  ])
  // If everything could be read, it can be said to be absent.
  expect(texts({})).toEqual([["no host", "infra/gw (not found)"]])
})

it("a map that could not read Services does not say a Route target is absent", () => {
  expect(
    looseOf(
      map([route("web", to({ name: "web" }))], {
        services: [],
        failed: [{ kind: "Service", reason: "denied", partial: false }],
      }),
    ),
  ).toEqual([["web", "→ web (services could not be read)", false]])
})

it("filtering by Route name and host keeps target workloads and unattached Routes", () => {
  const model = map([
    route("storefront", {
      hostnames: ["shop.example.com"],
      ...to({ name: "web" }),
    }),
    route("broken", {
      hostnames: ["old.example.com"],
      ...to({ name: "gone" }),
    }),
  ])
  const kept = (text: string) =>
    filterMap(model.namespaces, { ...NO_MAP_FILTER, text }).map(
      ({ workloads, loose }) => [workloads.length, loose.length],
    )
  expect(kept("shop.example")).toEqual([[1, 0]])
  expect(kept("storefront")).toEqual([[1, 0]])
  expect(kept("old.example")).toEqual([[0, 1]])
  expect(kept("nothing")).toEqual([])
})

it("Problems only keeps healthy workloads with warning Routes, Pods included, even under an Application filter", () => {
  const spec = { hostnames: ["shop.example.com"], ...to({ name: "web" }) }
  const narrowed = (
    status: unknown,
    filter: object,
    parts: Partial<ClusterMapData> = {},
  ) => {
    const [namespace] = map(
      [route("web", spec, status)],
      parts,
    ).namespaces.filter(({ name }) => name === "shop")
    // argo-cd.ts decides Application marks, so here the shape after they are attached is built.
    const marked = {
      ...namespace,
      workloads: namespace.workloads.map((workload) => ({
        ...workload,
        argo: [
          {
            app: "Application/argocd/shop",
            name: "shop",
            sync: "Synced",
            prune: false,
          },
        ],
      })),
    }
    return filterMap([marked], {
      ...NO_MAP_FILTER,
      problemsOnly: true,
      ...filter,
    }).flatMap(({ workloads }) => workloads.map(({ pods }) => pods.length))
  }
  const bad = denied("Accepted", "NotAllowedByListeners")
  expect(narrowed(bad, {})).toEqual([1])
  expect(narrowed(bad, { application: "Application/argocd/shop" })).toEqual([1])
  expect(narrowed(bad, { application: "Application/argocd/other" })).toEqual([])
  // While narrowed to a Node, look only at problem Pods on that Node.
  expect(narrowed(bad, { node: "node-1" })).toEqual([])
  expect(narrowed(undefined, {})).toEqual([])
  // If the Pods also have problems, narrow to the problem Pods even if there is a route warning.
  const owner = { kind: "StatefulSet", name: "web", uid: "sts" }
  const pods = [
    pod("shop", "web", { uid: "p0", owner }),
    pod("shop", "web", {
      uid: "p1",
      owner,
      status: "CrashLoopBackOff",
      ready: "0/1",
    }),
  ]
  expect(
    narrowed(bad, { application: "Application/argocd/shop" }, { pods }),
  ).toEqual([1])
})

it("when one Service has more than 3 Routes, only warning ones are rows and the rest are folded", () => {
  const rows = (count: number, bad: number) => {
    const card = cardOf(
      map(
        Array.from({ length: count }, (_, at) =>
          route(
            `r${at}`,
            to({ name: "web" }),
            at < bad ? denied("Accepted", "NotAllowedByListeners") : undefined,
          ),
        ),
      ),
    )
    return (card ? rowsOf(card) : [])
      .slice(2)
      .map((row) => (row.type === "more-routes" ? row.text : row.type))
  }
  expect(rows(3, 0)).toEqual(["route", "route", "route"])
  expect(rows(5, 0)).toEqual(["5 routes"])
  expect(rows(5, 1)).toEqual(["route", "4 more routes"])
})

it("a Route is opened with its group, not as a kind of the same name in another group", () => {
  expect(refOf("HTTPRoute", "shop", "web")?.kind).toMatchObject({
    group: "gateway.networking.k8s.io",
    plural: "httproutes",
  })
  expect(refOf("HTTPRoute", "shop", "web", "policy.linkerd.io")).toBeNull()
})

it("Gateway API kinds rejected on a narrowed map are separate from built-ins and not counted as all-rejected", () => {
  const failed = [
    { kind: "HTTPRoute", reason: "denied", partial: false, refused: true },
  ]
  expect(readGaps(data({ scope: "shop", failed }))).toMatchObject({
    refused: [],
    refusedArgoCd: [],
    refusedGateway: ["HTTPRoute"],
  })
  expect(readGaps(data({ failed })).refused).toEqual(failed)
  expect(
    allRefused(
      data({
        unreadable: true,
        failed: [
          { kind: "Pod", reason: "denied", partial: false, refused: true },
          { kind: "Gateway API", reason: "timed out", partial: false },
        ],
      }),
    ),
  ).toBe(true)
})

it("the map of a cluster without Gateway API has no Route rows", () => {
  const model = map([], { gatewayApi: undefined })
  expect(model.gatewayApi).toBe(false)
  expect(looseOf(model)).toEqual([])
})

it("warns on a Route whose parent Gateway is confirmed absent, not when merely unread", () => {
  const routes = [route("web", to({ name: "web" }))]
  const gatewayApi = { routes, gateways: [], listenerSets: [] }
  const shown = (parts: Partial<ClusterMapData>) =>
    routesOf(map(routes, { gatewayApi, ...parts })).map(({ note, warning }) => [
      note,
      warning,
    ])
  expect(shown({})).toEqual([["parent infra/gw not found", true]])
  expect(shown({ truncated: ["Gateway"] })).toEqual([["", false]])
})
