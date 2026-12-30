import { expect, it } from "vitest"
import {
  conditionReasons,
  crossNamespaceRefs,
  type FindParent,
  hostsOf,
  hostsText,
  isMeshRoute,
  listenerLines,
  listenersReported,
  parentFinder,
  routeOf,
  routeProblems,
  routeTarget,
} from "@/domain/gateway-api"

const condition = (
  type: string,
  status: string,
  reason = "",
  extra: object = {},
) => ({ type, status, reason, ...extra })

const route = (spec: object, parents: object[] = [], extra: object = {}) => ({
  apiVersion: "gateway.networking.k8s.io/v1",
  kind: "HTTPRoute",
  metadata: { name: "web", namespace: "shop", generation: 2, ...extra },
  spec,
  status: { parents },
})
const gateway = (name: string, listeners: object[], namespace = "infra") => ({
  metadata: { name, namespace },
  // Accepts Routes from any namespace. If written on the listener, that is used.
  spec: {
    listeners: listeners.map((listener) => ({
      allowedRoutes: { namespaces: { from: "All" } },
      ...listener,
    })),
  },
})
const finder = (
  gateways: unknown[],
  unread: (kind: string, namespace: string) => boolean = () => false,
): FindParent => parentFinder({ gateways, listenerSets: [] }, unread)

it("fills omitted group, kind and namespace with defaults, and keeps an empty group as core", () => {
  const { parents, backends } = routeOf(
    route({
      parentRefs: [
        { name: "gw", sectionName: "https" },
        { group: "", kind: "Service", name: "web", port: 80 },
      ],
      rules: [
        {
          backendRefs: [
            { name: "web", port: 80 },
            { name: "web", port: 81 },
            { name: "api", namespace: "infra" },
            {
              group: "inference.networking.k8s.io",
              kind: "InferencePool",
              name: "llm",
            },
          ],
        },
      ],
    }),
  )
  expect(parents.map(({ ref }) => ref)).toEqual([
    {
      group: "gateway.networking.k8s.io",
      kind: "Gateway",
      namespace: "shop",
      name: "gw",
      section: "https",
      port: null,
    },
    {
      group: "",
      kind: "Service",
      namespace: "shop",
      name: "web",
      section: "",
      port: 80,
    },
  ])
  // Different ports of the same Service are combined into one.
  expect(
    backends.map(({ group, kind, namespace, name }) =>
      [group, kind, namespace, name].join("/"),
    ),
  ).toEqual([
    "/Service/shop/web",
    "/Service/infra/api",
    "inference.networking.k8s.io/InferencePool/shop/llm",
  ])
})

it("merges status per parent, separating parents without status from parents removed from spec", () => {
  const { parents, reported } = routeOf(
    route(
      {
        parentRefs: [
          { name: "gw", sectionName: "http" },
          { name: "gw", sectionName: "https" },
          { name: "all" },
        ],
      },
      [
        {
          parentRef: { name: "gw", sectionName: "https" },
          conditions: [condition("Accepted", "True", "Accepted")],
        },
        // A controller that returns per-listener status for a reference that points to all
        // listeners.
        {
          parentRef: { name: "all", sectionName: "a" },
          conditions: [condition("Accepted", "True")],
        },
        {
          parentRef: { name: "all", sectionName: "b" },
          conditions: [condition("Accepted", "False", "NotAllowedByListeners")],
        },
        {
          parentRef: { name: "old" },
          conditions: [condition("Accepted", "False", "NoMatchingParent")],
        },
      ],
    ),
  )
  expect(reported).toBe(true)
  expect(
    parents.map(({ ref, reported, current }) => [
      ref.name,
      ref.section,
      reported,
      current,
    ]),
  ).toEqual([
    ["gw", "http", false, true],
    ["gw", "https", true, true],
    ["all", "a", true, true],
    ["all", "b", true, true],
    ["old", "", true, false],
  ])
})

it("does not count the status of a parent removed from spec as a Route problem", () => {
  const spec = { parentRefs: [{ name: "gw", namespace: "infra" }] }
  const parentRef = { name: "gw", namespace: "infra" }
  expect(
    routeProblems(
      routeOf(
        route(spec, [
          {
            parentRef,
            conditions: [
              condition("Accepted", "False", "NotAllowedByListeners"),
              condition("ResolvedRefs", "False", "RefNotPermitted"),
            ],
          },
          {
            parentRef: { name: "old" },
            conditions: [condition("Accepted", "False", "NoMatchingParent")],
          },
        ]),
      ),
    ),
  ).toEqual([
    "not accepted by infra/gw: NotAllowedByListeners",
    "references not resolved: RefNotPermitted",
  ])
  // Unknown only means not decided yet.
  expect(
    routeProblems(
      routeOf(
        route(spec, [
          {
            parentRef,
            conditions: [condition("Accepted", "Unknown", "Pending")],
          },
        ]),
      ),
    ),
  ).toEqual([])
  // A False left over right after a fix.
  expect(
    routeProblems(
      routeOf(
        route(spec, [
          {
            parentRef,
            conditions: [
              condition("Accepted", "False", "NoMatchingParent", {
                observedGeneration: 1,
              }),
            ],
          },
        ]),
      ),
    ),
  ).toEqual([
    "before the latest change, not accepted by infra/gw: NoMatchingParent",
  ])
})

it("marks a Condition with an old observedGeneration as not yet evaluated", () => {
  const stale = (observedGeneration?: number) =>
    routeOf(
      route({ parentRefs: [{ name: "gw" }] }, [
        {
          parentRef: { name: "gw" },
          conditions: [
            condition("Accepted", "True", "", { observedGeneration }),
          ],
        },
      ]),
    ).parents[0].conditions[0].stale
  expect(stale(1)).toBe(true)
  expect(stale(2)).toBe(false)
  // With a controller that does not write it, it cannot be called stale.
  expect(stale(undefined)).toBe(false)
})

it("shows reasons only for abnormal and undecided ones", () => {
  const { conditions } = routeOf(
    route({ parentRefs: [{ name: "gw" }] }, [
      {
        parentRef: { name: "gw" },
        conditions: [
          condition("Accepted", "True", "Accepted", { message: "ok" }),
          condition("ResolvedRefs", "False", "BackendNotFound", {
            message: "service web not found",
          }),
          condition("PartiallyInvalid", "True", "UnsupportedValue"),
          condition("Programmed", "Unknown", "Pending"),
          condition("Conflicted", "False", "NoConflicts"),
          condition("example.com/Extra", "True", "Fine"),
        ],
      },
    ]),
  ).parents[0]
  expect(conditionReasons(conditions)).toEqual([
    "BackendNotFound: service web not found",
    "UnsupportedValue",
    "Pending",
  ])
})

it("matches per-listener status by name, and does not count the default Conditions right after creation as reports", () => {
  const object = {
    metadata: { name: "gw", namespace: "infra", generation: 3 },
    spec: {
      listeners: [
        { name: "http", port: 80, protocol: "HTTP" },
        {
          name: "https",
          port: 443,
          protocol: "HTTPS",
          hostname: "*.example.com",
        },
      ],
    },
    status: {
      listeners: [
        {
          name: "https",
          attachedRoutes: 0,
          conditions: [
            condition("Programmed", "False", "Invalid", {
              observedGeneration: 2,
            }),
          ],
        },
      ],
    },
  }
  expect(listenerLines(object)).toMatchObject([
    { name: "http", hostname: "", attached: null, reported: false },
    {
      name: "https",
      attached: 0,
      reported: true,
      conditions: [{ stale: true }],
    },
  ])
  expect(listenersReported(object)).toBe(true)
  const fresh = (conditions: object[]) =>
    listenersReported({ ...object, status: { conditions } })
  expect(fresh([])).toBe(false)
  expect(fresh([condition("Accepted", "Unknown", "Pending")])).toBe(false)
  expect(fresh([condition("Accepted", "False", "Invalid")])).toBe(true)
})

it("collects references to other namespaces, including targets and certificates inside filters", () => {
  const names = (object: unknown) =>
    crossNamespaceRefs(object).map(
      ({ kind, namespace, name }) => `${kind} ${namespace}/${name}`,
    )
  expect(
    names(
      route({
        rules: [
          {
            backendRefs: [
              { name: "web" },
              { name: "api", namespace: "infra" },
              { name: "same", namespace: "shop" },
            ],
            filters: [
              {
                type: "RequestMirror",
                requestMirror: {
                  backendRef: { name: "copy", namespace: "ops" },
                },
              },
            ],
          },
          { backendRefs: [{ name: "api", namespace: "infra" }] },
        ],
      }),
    ),
  ).toEqual(["Service infra/api", "Service ops/copy"])
  expect(
    names({
      metadata: { name: "gw", namespace: "infra" },
      spec: {
        listeners: [
          {
            name: "https",
            tls: {
              certificateRefs: [
                { name: "own" },
                { name: "cert", namespace: "certs" },
              ],
            },
          },
        ],
      },
    }),
  ).toEqual(["Secret certs/cert"])
})

it("uses hostnames for hosts, and if omitted inherits the hosts of listeners it can attach to", () => {
  const find = finder([
    gateway("gw", [
      { name: "http", port: 80, protocol: "HTTP" },
      { name: "a", port: 443, protocol: "HTTPS", hostname: "a.example.com" },
      { name: "db", port: 5432, protocol: "TCP", hostname: "db.example.com" },
    ]),
  ])
  const hosts = (spec: object, by = find) => hostsOf(routeOf(route(spec)), by)
  const parent = { name: "gw", namespace: "infra" }
  expect(
    hosts({ hostnames: ["shop.example.com"], parentRefs: [parent] }),
  ).toEqual({ hosts: ["shop.example.com"], gaps: [] })
  // A listener without a host accepts any host. Hosts of listeners that do not accept HTTP routes
  // are not included.
  expect(hosts({ parentRefs: [parent] }).hosts).toEqual(["*", "a.example.com"])
  expect(
    hosts({ parentRefs: [{ ...parent, sectionName: "a" }] }).hosts,
  ).toEqual(["a.example.com"])
  expect(hosts({ parentRefs: [{ ...parent, port: 443 }] }).hosts).toEqual([
    "a.example.com",
  ])

  // Distinguishes a parent that has not been read from one that does not exist.
  const unread = hosts(
    { parentRefs: [parent] },
    finder([], () => true),
  )
  expect(unread).toEqual({ hosts: [], gaps: ["host not read"] })
  expect(hostsText(unread)).toBe("host not read")
  expect(hostsText(hosts({ parentRefs: [parent] }, finder([])))).toBe("no host")
})

it("a Route without hostnames does not inherit hosts of listeners whose allowedRoutes reject it", () => {
  const listener = (name: string, allowedRoutes?: object) => ({
    name,
    port: 443,
    protocol: "HTTPS",
    hostname: `${name}.example.com`,
    allowedRoutes,
  })
  const from = (value: string) => ({ namespaces: { from: value } })
  const parent = { name: "gw", namespace: "infra" }
  const hosts = (listeners: object[], ref: object = parent, by = "infra") =>
    hostsText(
      hostsOf(
        routeOf(route({ parentRefs: [ref] })),
        finder([gateway("gw", listeners, by)]),
      ),
    )
  // Omitting from means Same. It accepts only Routes in the same namespace as the parent.
  expect(
    hosts([
      listener("omitted"),
      listener("same", from("Same")),
      listener("none", from("None")),
      listener("all", from("All")),
    ]),
  ).toBe("all.example.com")
  expect(hosts([listener("omitted")], { name: "gw" }, "shop")).toBe(
    "omitted.example.com",
  )
  const kinds = (...allowed: object[]) => ({ ...from("All"), kinds: allowed })
  expect(
    hosts([
      listener("grpc", kinds({ kind: "GRPCRoute" })),
      listener("other", kinds({ group: "example.com", kind: "HTTPRoute" })),
      listener("http", kinds({ kind: "GRPCRoute" }, { kind: "HTTPRoute" })),
    ]),
  ).toBe("http.example.com")
})

it("states the host of a listener decided by namespace labels only when accepted and narrowed to one", () => {
  const listener = (name: string) => ({
    name,
    port: 443,
    protocol: "HTTPS",
    hostname: `${name}.example.com`,
    allowedRoutes: { namespaces: { from: "Selector" } },
  })
  const find = finder([gateway("gw", [listener("a"), listener("b")])])
  const text = (sectionName?: string, observedGeneration = 2) => {
    const ref = { name: "gw", namespace: "infra", sectionName }
    const conditions = [
      condition("Accepted", "True", "Accepted", { observedGeneration }),
    ]
    return hostsText(
      hostsOf(
        routeOf(route({ parentRefs: [ref] }, [{ parentRef: ref, conditions }])),
        find,
      ),
    )
  }
  expect(text("a")).toBe("a.example.com")
  expect(text()).toBe("host depends on namespace labels")
  // Having been accepted in a previous generation is not evidence now.
  expect(text("a", 1)).toBe("host depends on namespace labels")
})

it("treats a parent of a kind it cannot read as not read, rather than as having no host", () => {
  const text = (ref: object) =>
    hostsText(hostsOf(routeOf(route({ parentRefs: [ref] })), finder([])))
  expect(
    text({
      group: "gateway.networking.x-k8s.io",
      kind: "XListenerSet",
      name: "extra",
    }),
  ).toBe("host not read")
  expect(text({ group: "", kind: "Service", name: "web" })).toBe("no host")
})

it("treats a Route whose only parents are Services as for the mesh, and one with a Gateway parent as an external entry", () => {
  const service = { group: "", kind: "Service", name: "web" }
  const mesh = (parentRefs: object[]) =>
    isMeshRoute(routeOf(route({ parentRefs })))
  expect(mesh([service])).toBe(true)
  expect(mesh([service, { name: "gw" }])).toBe(false)
  expect(mesh([])).toBe(false)
})

it("builds the base of a route URL from the first non-wildcard host and the path to open", () => {
  const target = (hostnames: string[], ...paths: object[]) =>
    routeTarget(
      route({
        hostnames,
        rules: [{ matches: paths.map((path) => ({ path })) }],
      }),
    )
  expect(
    target(
      ["*.example.com", "shop.example.com"],
      { type: "RegularExpression", value: "/v[0-9]+" },
      { type: "PathPrefix", value: "/cart" },
    ),
  ).toEqual({ scheme: null, host: "shop.example.com", path: "/cart" })
  expect(target(["*.example.com"])).toBeNull()
  expect(
    routeTarget({
      ...route({ hostnames: ["a.example.com"] }),
      kind: "GRPCRoute",
    }),
  ).toBeNull()
})
