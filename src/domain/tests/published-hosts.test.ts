import { expect, it } from "vitest"
import {
  filterHosts,
  type PublishedReads,
  publishedHosts,
} from "@/domain/published-hosts"

const hosts = (parts: Partial<PublishedReads>) =>
  publishedHosts({
    ingresses: [],
    routes: [],
    gateways: [],
    listenerSets: [],
    services: [],
    unread: () => false,
    ...parts,
  })

const ingress = (name: string, spec: object, address?: object) => ({
  metadata: { name, namespace: "shop" },
  spec,
  status: { loadBalancer: { ingress: address ? [address] : undefined } },
})
const rule = (host: string | undefined, ...paths: string[]) => ({
  host,
  http: {
    paths: paths.map((path) => ({
      path,
      pathType: "Prefix",
      backend: { service: { name: "web", port: { number: 80 } } },
    })),
  },
})
const GATEWAY = {
  metadata: { name: "gw", namespace: "infra" },
  spec: {
    listeners: [
      {
        name: "http",
        port: 80,
        protocol: "HTTP",
        allowedRoutes: { namespaces: { from: "All" } },
      },
      {
        name: "https",
        port: 8443,
        protocol: "HTTPS",
        hostname: "*.example.com",
        allowedRoutes: { namespaces: { from: "All" } },
      },
    ],
  },
  status: { addresses: [{ value: "192.0.2.10" }] },
}
const PARENT = { name: "gw", namespace: "infra" }
const route = (
  name: string,
  spec: object,
  conditions: object[] | null = [],
) => ({
  metadata: { name, namespace: "shop" },
  spec: { parentRefs: [PARENT], ...spec },
  status: {
    parents: conditions === null ? [] : [{ parentRef: PARENT, conditions }],
  },
})
const matches = (value: string, type = "PathPrefix") => ({
  rules: [{ matches: [{ path: { type, value } }] }],
})

it("makes one row per host for Ingress, opening TLS hosts with https", () => {
  expect(
    hosts({
      ingresses: [
        ingress(
          "web",
          {
            ingressClassName: "traefik",
            tls: [{ hosts: ["a.example.com"] }],
            rules: [
              rule("a.example.com", "/cart", "/"),
              rule("b.example.com", "/api"),
              rule("*.example.com", "/"),
              rule(undefined, "/"),
            ],
          },
          { ip: "192.0.2.1" },
        ),
      ],
    }),
  ).toMatchObject([
    {
      host: "*.example.com",
      url: null,
      // A wildcard cannot be opened but can be copied.
      copy: "*.example.com",
    },
    {
      host: "a.example.com",
      paths: ["/cart", "/"],
      via: "traefik",
      addresses: ["192.0.2.1"],
      url: "https://a.example.com/",
      copy: "https://a.example.com/",
      source: { kind: "Ingress", namespace: "shop", name: "web" },
    },
    { host: "b.example.com", url: "http://b.example.com/api" },
    // Lines accepting any host go last.
    { host: "*", url: null, copy: null },
  ])
})

it("decides HTTPRoute scheme and port by the listener accepting the host", () => {
  const [shop, other] = hosts({
    gateways: [GATEWAY],
    routes: [
      route("web", {
        hostnames: ["shop.example.com", "shop.test"],
        ...matches("/cart"),
      }),
    ],
  })
  expect(shop).toMatchObject({
    host: "shop.example.com",
    paths: ["/cart"],
    via: "infra/gw",
    addresses: ["192.0.2.10"],
    url: "https://shop.example.com:8443/cart",
    problems: [],
  })
  // Does not match the https listener host.
  expect(other.url).toBe("http://shop.test/cart")
})

it("an HTTPRoute without hostnames uses listener hosts, and writes unread for an unreadable Gateway", () => {
  const routes = [route("web", matches("/"))]
  expect(
    hosts({ gateways: [GATEWAY], routes }).map(({ host }) => host),
  ).toEqual(["*.example.com", "*"])
  expect(hosts({ routes, unread: () => true })).toMatchObject([
    {
      host: "host not read",
      known: false,
      addresses: ["Not read"],
      url: null,
      copy: null,
    },
  ])
  // If the Gateway is not read, the scheme is not decided even if the host is known.
  expect(
    hosts({
      routes: [route("web", { hostnames: ["shop.example.com"] })],
      unread: () => true,
    }),
  ).toMatchObject([
    { host: "shop.example.com", url: null, copy: "shop.example.com" },
  ])
})

it("does not list hosts of listeners not accepting Routes from other namespaces, or build URLs with their scheme", () => {
  const gateway = {
    ...GATEWAY,
    spec: {
      listeners: [
        {
          name: "admin",
          port: 443,
          protocol: "HTTPS",
          hostname: "admin.example.com",
        },
        {
          name: "apps",
          port: 80,
          protocol: "HTTP",
          hostname: "apps.example.com",
          allowedRoutes: { namespaces: { from: "All" } },
        },
      ],
    },
  }
  const urls = (spec: object) =>
    hosts({ gateways: [gateway], routes: [route("web", spec)] }).map(
      ({ host, url }) => [host, url],
    )
  expect(urls({})).toEqual([["apps.example.com", "http://apps.example.com/"]])
  expect(urls({ hostnames: ["admin.example.com"] })).toEqual([
    ["admin.example.com", null],
  ])
})

it("writes that host and address are not read for HTTPRoutes with parents of unknown kinds", () => {
  const parentRefs = [
    {
      group: "gateway.networking.x-k8s.io",
      kind: "XListenerSet",
      name: "extra",
    },
  ]
  expect(hosts({ routes: [route("web", { parentRefs })] })).toMatchObject([
    { host: "host not read", known: false, addresses: ["Not read"], url: null },
  ])
})

it("adds a note to HTTPRoutes not accepted or without status", () => {
  const problems = (conditions: object[] | null, spec: object = {}) =>
    hosts({
      gateways: [GATEWAY],
      routes: [
        route("web", { hostnames: ["a.example.com"], ...spec }, conditions),
      ],
    })[0].problems
  expect(
    problems([
      { type: "Accepted", status: "False", reason: "NotAllowedByListeners" },
    ]),
  ).toEqual(["not accepted by infra/gw: NotAllowedByListeners"])
  expect(problems(null)).toEqual(["no controller has reported status"])
  expect(problems(null, { parentRefs: [] })).toEqual(["no parent Gateway"])
})

it("shows the parent Gateway address for an HTTPRoute with a ListenerSet parent", () => {
  expect(
    hosts({
      gateways: [GATEWAY],
      listenerSets: [
        {
          metadata: { name: "extra", namespace: "shop" },
          spec: {
            parentRef: PARENT,
            listeners: [
              {
                name: "web",
                port: 443,
                protocol: "HTTPS",
                hostname: "x.example.com",
              },
            ],
          },
        },
      ],
      routes: [
        route(
          "web",
          { parentRefs: [{ kind: "ListenerSet", name: "extra" }] },
          null,
        ),
      ],
    }),
  ).toMatchObject([
    {
      host: "x.example.com",
      via: "ListenerSet extra",
      addresses: ["192.0.2.10"],
      url: "https://x.example.com/",
    },
  ])
})

it("does not list mesh HTTPRoutes", () => {
  expect(
    hosts({
      routes: [
        route("mesh", {
          hostnames: ["web"],
          parentRefs: [{ group: "", kind: "Service", name: "web" }],
        }),
      ],
    }),
  ).toEqual([])
})

it("adds names only when another resource has a route with both the same host and path", () => {
  const rows = hosts({
    gateways: [GATEWAY],
    ingresses: [
      ingress("a", { rules: [rule("a.example.com", "/", "/cart")] }),
      ingress("b", { rules: [rule("a.example.com", "/api")] }),
      ingress("c", { rules: [rule("b.example.com", "/")] }),
    ],
    routes: [route("d", { hostnames: ["a.example.com"], ...matches("/cart") })],
  })
  expect(rows.map(({ source, same }) => [source.name, same])).toEqual([
    ["d", ["Ingress shop/a"]],
    ["a", ["HTTPRoute shop/d"]],
    ["b", []],
    ["c", []],
  ])
})

it("opens LoadBalancer Services only when http or https is known from the port", () => {
  const service = (
    name: string,
    ports: object[],
    address?: object,
    type = "LoadBalancer",
  ) => ({
    metadata: { name, namespace: "shop" },
    spec: { type, ports },
    status: { loadBalancer: { ingress: address ? [address] : [] } },
  })
  const rows = hosts({
    services: [
      service("web", [{ port: 80 }, { port: 443 }], { ip: "192.0.2.1" }),
      service("alt", [{ name: "http-web", port: 3000 }], {
        hostname: "lb.example.com",
      }),
      service("v6", [{ port: 8080 }], { ip: "2001:db8::1" }),
      service("db", [{ port: 5432 }], { ip: "192.0.2.4" }),
      service("wait", [{ port: 80 }]),
      service("inner", [{ port: 80 }], undefined, "ClusterIP"),
    ],
  })
  expect(
    rows
      .map(({ source, host, url, copy }) => [source.name, host, url, copy])
      .sort(),
  ).toEqual([
    [
      "alt",
      "lb.example.com",
      "http://lb.example.com:3000/",
      "http://lb.example.com:3000/",
    ],
    // Cannot be decided from the port alone.
    ["db", "192.0.2.4", null, "192.0.2.4"],
    [
      "v6",
      "2001:db8::1",
      "http://[2001:db8::1]:8080/",
      "http://[2001:db8::1]:8080/",
    ],
    ["wait", "no address yet", null, null],
    ["web", "192.0.2.1", "https://192.0.2.1/", "https://192.0.2.1/"],
  ])
  expect(rows.find(({ source }) => source.name === "web")?.paths).toEqual([
    "Ports 80, 443",
  ])
})

it("the filter keeps rows containing it in host, path, owner, class or address", () => {
  const rows = hosts({
    ingresses: [
      ingress("web", {
        ingressClassName: "traefik",
        rules: [rule("a.example.com", "/cart")],
      }),
      ingress("api", { rules: [rule("b.example.com", "/")] }),
    ],
  })
  const names = (query: string) =>
    filterHosts(rows, query).map(({ source }) => source.name)
  expect(names("A.EXAMPLE")).toEqual(["web"])
  expect(names("cart")).toEqual(["web"])
  expect(names("traefik")).toEqual(["web"])
  expect(names("shop/api")).toEqual(["api"])
  expect(names("  ")).toEqual(["web", "api"])

  // Remains both for "Any host" of the line accepting any host and for names of peers with
  // overlapping host and path.
  const shared = hosts({
    ingresses: [
      ingress("one", { rules: [rule(undefined, "/")] }),
      ingress("two", { rules: [rule(undefined, "/")] }),
      ingress("three", { rules: [rule("c.example.com", "/")] }),
    ],
  })
  const kept = (query: string) =>
    filterHosts(shared, query).map(({ source }) => source.name)
  expect(kept("any host")).toEqual(["one", "two"])
  expect(kept("shop/two")).toEqual(["one", "two"])
})
