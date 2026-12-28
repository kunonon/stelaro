import { expect, it, vi } from "vitest"
import { readUrlTrace } from "@/adapter/in/hooks/read-url-trace"
import {
  item,
  runningPod,
  service,
  sliceKind,
  traceCluster,
} from "@/adapter/in/hooks/tests/trace-cluster"
import type { CertificateSummary } from "@/domain/certificate"
import {
  GATEWAY_KIND,
  HTTP_ROUTE_KIND,
  LISTENER_SET_KIND,
} from "@/domain/gateway-api"
import type { Stage } from "@/domain/stages"
import type { TraceUrl } from "@/domain/url-trace"

type Items = Parameters<typeof traceCluster>[0]

const HOST = "shop.example.com"
const known = <T>(kind: T) => ({ kind, absent: false, error: "" })
const KINDS = {
  slice: known(sliceKind),
  route: known(HTTP_ROUTE_KIND),
  gateway: known(GATEWAY_KIND),
  listenerSet: known(LISTENER_SET_KIND),
}

const web0 = runningPod("shop/web-0", { app: "web" }, "10.0.0.2")
const base = [
  item("IngressClass", "traefik"),
  web0,
  ...service(
    "shop/web",
    {
      clusterIP: "10.43.0.5",
      selector: { app: "web" },
      ports: [{ name: "http", port: 80, targetPort: 8080 }],
    },
    [web0],
    [{ name: "http", port: 8080, protocol: "TCP" }],
  ),
]

const certificate = (over: object = {}): CertificateSummary => ({
  certificates: [
    {
      subject: "",
      issuer: "",
      dnsNames: [HOST],
      ipAddresses: [],
      notBefore: "2020-01-01T00:00:00Z",
      notAfter: "2999-01-01T00:00:00Z",
      ...over,
    },
  ],
  ordered: true,
  key: { kind: "match" },
})

async function trace(
  url: Partial<TraceUrl>,
  items: Items,
  {
    deny,
    namespaces = [],
    summary = certificate(),
  }: {
    deny?: string[]
    namespaces?: string[]
    summary?: CertificateSummary
  } = {},
) {
  const { api, sent } = traceCluster(items, deny)
  const readCertificate = vi.fn(
    async (_: string, namespace: string, name: string) =>
      name === "missing"
        ? ({ kind: "refused", code: 404, error: "", retryable: false } as const)
        : ({
            kind: "read",
            readAt: 1,
            summary,
            problem: null,
            namespace,
          } as const),
  )
  const result = await readUrlTrace(
    { ...api, readCertificate },
    "c",
    KINDS,
    { scheme: "https", host: HOST, port: null, path: "/", ...url },
    namespaces,
  )
  return {
    ...result,
    sent,
    readCertificate,
    states: result.entries.map(({ stages }) =>
      stages.map(({ id, state }) => `${id} ${state}`).join(", "),
    ),
    words: result.entries
      .flatMap(({ title, stages }) => [title, ...stages.map(words)])
      .join(" || "),
  }
}
const words = ({ text, notes, items }: Stage) =>
  [
    text,
    ...notes,
    ...items.flatMap((entry) => [entry.label, entry.text, ...entry.reasons]),
  ].join(" | ")

const ingress = (
  name: string,
  {
    port = { name: "http" } as object,
    backend = "web",
    secret = "tls",
    className = "traefik",
    namespace = "shop",
    path = "/",
  } = {},
) =>
  item("Ingress", `${namespace}/${name}`, {
    spec: {
      ingressClassName: className,
      tls: secret ? [{ hosts: [HOST], secretName: secret }] : undefined,
      rules: [
        {
          host: HOST,
          http: {
            paths: [
              {
                path,
                pathType: "Prefix",
                backend: { service: { name: backend, port } },
              },
            ],
          },
        },
      ],
    },
  })

it("traces Ingress rules, Service port, endpoints and certificate in order", async () => {
  const { states, words, readCertificate, entries } = await trace({}, [
    ...base,
    ingress("web"),
  ])
  expect(states).toEqual(["rule done, port done, endpoints done, tls done"])
  expect(words).toContain("Ingress class traefik")
  expect(entries[0].stages[0].items[0].target).toMatchObject({
    kind: "Ingress",
    name: "web",
  })
  expect(readCertificate).toHaveBeenCalledWith("c", "shop", "tls")
})

it.each<[string, Parameters<typeof ingress>[1], string]>([
  [
    "the Service is missing",
    { backend: "gone" },
    "rule done, port failed, endpoints unreached, tls done",
  ],
  [
    "the port is missing",
    { port: { number: 8080 } },
    "rule done, port failed, endpoints unreached, tls done",
  ],
  [
    "the Secret is missing",
    { secret: "missing" },
    "rule done, port done, endpoints done, tls failed",
  ],
  [
    "no Secret is specified",
    { secret: "" },
    "rule done, port done, endpoints done, tls unknown",
  ],
  [
    "the IngressClass is missing",
    { className: "ngnix" },
    "rule unknown, port done, endpoints done, tls done",
  ],
  [
    "no IngressClass is specified",
    { className: "" },
    "rule unknown, port done, endpoints done, tls done",
  ],
])("when %s, changes only that stage", async (_, options, expected) => {
  const { states } = await trace({}, [...base, ingress("web", options)])
  expect(states).toEqual([expected])
})

it.each([
  [{ notAfter: "2021-01-01T00:00:00Z" }, "Expired"],
  [{ dnsNames: ["other.example.com"] }, `does not cover ${HOST}`],
  [{ notBefore: "2998-01-01T00:00:00Z" }, "Not valid yet"],
])("an unusable certificate breaks only TLS: %o", async (over, reason) => {
  const { states, words } = await trace({}, [...base, ingress("web")], {
    summary: certificate(over),
  })
  expect(states).toEqual(["rule done, port done, endpoints done, tls failed"])
  expect(words).toContain(reason)
})

it("an http URL has no TLS stage and reads no certificate", async () => {
  const { states, readCertificate } = await trace(
    { scheme: "http" },
    [...base, ingress("web")],
    { summary: certificate({ notAfter: "2021-01-01T00:00:00Z" }) },
  )
  expect(states).toEqual(["rule done, port done, endpoints done"])
  expect(readCertificate).not.toHaveBeenCalled()
})

it("with several entry points, splits them by IngressClass", async () => {
  const { found, entries } = await trace({}, [
    ...base,
    ingress("web"),
    ingress("web2", { className: "nginx" }),
  ])
  expect(found).toBe(2)
  expect(entries.map(({ title }) => title)).toEqual([
    "Ingress class traefik",
    "Ingress class nginx",
  ])
})

it("with no matching rule, Broken, listing the paths on that host", async () => {
  const items = [...base, ingress("web")]
  const { states, words, found } = await trace(
    { host: "nope.example.com" },
    items,
  )
  expect(found).toBe(0)
  expect(states).toEqual(["rule failed"])
  expect(words).toContain(
    "No Ingress or HTTPRoute matches host nope.example.com",
  )
})

it("when all namespaces are rejected, reads fallbacks and, without a match, adds the range, not Broken", async () => {
  const deny = ["Ingress *", "HTTPRoute *", "Gateway *", "ListenerSet *"]
  const { states, notes, words } = await trace(
    { host: "nope.example.com" },
    [...base, ingress("web")],
    { deny, namespaces: ["shop"] },
  )
  expect(states).toEqual(["rule unknown"])
  // There is an unread range, so it does not say there is no entry point
  expect(words).toContain("Entry point not known")
  expect(words).not.toContain("No entry point")
  expect(notes.join(" ")).toContain("in namespace shop were read")
  const found = await trace({}, [...base, ingress("web")], {
    deny,
    namespaces: ["shop"],
  })
  expect(found.states[0]).toContain("rule done")
})

it("when the Service cannot be read, shows the reason as Cannot tell", async () => {
  const { states, words } = await trace({}, [...base, ingress("web")], {
    deny: ["Service"],
  })
  expect(states).toEqual([
    "rule done, port unknown, endpoints unreached, tls done",
  ])
  expect(words).toContain('services "web" is forbidden')
})

const ACCEPTED = [
  { type: "Accepted", status: "True", reason: "Accepted" },
  { type: "ResolvedRefs", status: "True", reason: "ResolvedRefs" },
]
const gateway = (listeners: object[]) =>
  item("Gateway", "infra/edge", {
    spec: {
      listeners: listeners.map((listener) => ({
        allowedRoutes: { namespaces: { from: "All" } },
        ...listener,
      })),
    },
  })
const http = { name: "http", port: 80, protocol: "HTTP" }
const https = {
  name: "https",
  port: 443,
  protocol: "HTTPS",
  tls: { certificateRefs: [{ name: "edge-tls" }] },
}
const httpRoute = (
  name: string,
  rule: object,
  {
    section,
    conditions = ACCEPTED,
    creationTimestamp = "2026-01-01T00:00:00Z",
    hostnames = [HOST],
  }: {
    section?: string
    conditions?: object[]
    creationTimestamp?: string
    hostnames?: string[]
  } = {},
) => {
  const parentRef = { name: "edge", namespace: "infra", sectionName: section }
  return item(
    "HTTPRoute",
    `shop/${name}`,
    {
      spec: { parentRefs: [parentRef], hostnames, rules: [rule] },
      status: { parents: conditions.length ? [{ parentRef, conditions }] : [] },
    },
    { generation: 1, creationTimestamp },
  )
}
const toWeb = { backendRefs: [{ name: "web", port: 80 }] }
const redirect = {
  filters: [
    {
      type: "RequestRedirect",
      requestRedirect: { scheme: "https", statusCode: 301 },
    },
  ],
}

it("with http redirect beside https, picks the Route of the listener matching the URL scheme", async () => {
  const items = [
    ...base,
    gateway([http, https]),
    // Created first, so without narrowing by listener this one would be chosen
    httpRoute("to-https", redirect, {
      section: "http",
      creationTimestamp: "2020-01-01T00:00:00Z",
    }),
    httpRoute("web", toWeb, { section: "https" }),
  ]
  const secure = await trace({ scheme: "https" }, items)
  expect(secure.states).toEqual([
    "rule done, port done, endpoints done, tls done",
  ])
  expect(secure.words).toContain("HTTPRoute shop/web")
  // The Secret is read from the Gateway's namespace
  expect(secure.readCertificate).toHaveBeenCalledWith("c", "infra", "edge-tls")
  const plain = await trace({ scheme: "http" }, items)
  expect(plain.states).toEqual([
    "rule done, port unreached, endpoints unreached",
  ])
  expect(plain.words).toContain("answers with a redirect (301) to scheme https")
  // Without a scheme, both are examined
  const both = await trace({ scheme: "" }, items)
  expect(both.entries.map(({ title }) => title)).toEqual([
    "Gateway infra/edge, HTTPS listener https",
    "Gateway infra/edge, HTTP listener http",
  ])
})

it("with no listener for the URL scheme, Rule is Broken; a number-only difference is undeterminable", async () => {
  const none = await trace({}, [
    ...base,
    gateway([http]),
    httpRoute("web", toWeb),
  ])
  expect(none.states[0]).toContain("rule failed")
  expect(none.words).toContain("Gateway infra/edge has no HTTPS listener")
  const moved = await trace({}, [
    ...base,
    gateway([{ ...https, port: 8443 }]),
    httpRoute("web", toWeb),
  ])
  expect(moved.states[0]).toContain("rule unknown, port done")
  expect(moved.words).toContain("The listener is on port 8443, not 443")
  const other = await trace({}, [
    ...base,
    gateway([{ ...https, hostname: "*.other.example" }]),
    httpRoute("web", toWeb),
  ])
  expect(other.words).toContain("has no HTTPS listener for host")
})

it.each<[string, object[], string, string]>([
  [
    "is not accepted",
    [{ type: "Accepted", status: "False", reason: "NotAllowedByListeners" }],
    "rule failed",
    "NotAllowedByListeners",
  ],
  [
    "has no status written by the controller",
    [],
    "rule unknown",
    "No controller has reported status",
  ],
])("when the HTTPRoute %s", async (_, conditions, state, reason) => {
  const { states, words } = await trace({}, [
    ...base,
    gateway([https]),
    httpRoute("web", toWeb, { conditions }),
  ])
  expect(states[0]).toContain(state)
  expect(words).toContain(reason)
})

it("without permission to the Service in another namespace, Broken", async () => {
  const { states, words } = await trace({}, [
    ...base,
    gateway([https]),
    httpRoute(
      "web",
      { backendRefs: [{ name: "far", namespace: "other", port: 80 }] },
      {
        conditions: [
          ACCEPTED[0],
          { type: "ResolvedRefs", status: "False", reason: "RefNotPermitted" },
        ],
      },
    ),
  ])
  expect(states[0]).toContain("rule failed")
  expect(words).toContain("RefNotPermitted")
})

it("for weighted backends, lists those with weight above 0 and does not say it stops when only one is wrong", async () => {
  const { entries, states } = await trace({}, [
    ...base,
    gateway([https]),
    httpRoute("web", {
      backendRefs: [
        { name: "web", port: 80, weight: 9 },
        { name: "gone", port: 80, weight: 1 },
        { name: "off", port: 80, weight: 0 },
      ],
    }),
  ])
  // The endpoint of a missing Service is not examined, but the results of the remaining backends
  // are not hidden
  expect(states[0]).toContain("port failed, endpoints done")
  expect(
    entries[0].stages[1].items.map(({ label, state }) => [label, state]),
  ).toEqual([
    ["Service shop/web (weight 9)", "done"],
    ["Service shop/gone (weight 1)", "failed"],
  ])
  expect(entries[0].stuck).toBeNull()
})

it("when the parent Gateway cannot be read, undeterminable; when absent, Broken", async () => {
  const items = [...base, httpRoute("web", toWeb)]
  expect((await trace({}, items)).states[0]).toContain("rule failed")
  const unread = await trace({}, items, { deny: ["Gateway"] })
  expect(unread.states[0]).toContain("rule unknown")
  expect(unread.notes.join(" ")).toContain("gateways is forbidden")
})

it("if the parent Gateway of an HTTPRoute without hostnames is unreadable, does not claim no rule matches", async () => {
  const items = [...base, httpRoute("web", toWeb, { hostnames: [] })]
  const unread = await trace({}, [...items, gateway([https])], {
    deny: ["Gateway"],
  })
  expect(unread.states[0]).toContain("rule unknown")
  expect(unread.words).toContain("Gateway infra/edge could not be read")
  expect(unread.words).toContain("HTTPRoute shop/web names it as its parent")
  // If it is known that the parent does not accept it, make it Broken and show that Route as the
  // reason
  for (const [parents, reason] of [
    [[], "its parent Gateway infra/edge does not exist"],
    [[gateway([http])], "Gateway infra/edge has no HTTPS listener"],
  ] as const) {
    const { states, words, found } = await trace({}, [...items, ...parents])
    expect(found).toBe(0)
    expect(states).toEqual(["rule failed"])
    expect(words).toContain(
      `HTTPRoute shop/web sets no hostname, but ${reason}`,
    )
    expect(words).not.toContain("No Ingress or HTTPRoute")
  }
})

it("looks for a certificate missing from the chosen Ingress in others of the class, without asserting use", async () => {
  const items = [
    ...base,
    ingress("root"),
    ingress("api", { path: "/api", secret: "" }),
  ]
  const shared = await trace({ path: "/api" }, items)
  expect(shared.states[0]).toContain("tls unknown")
  expect(shared.words).toContain("It was found in Ingress shop/root.")
  expect(shared.readCertificate).toHaveBeenCalledWith("c", "shop", "tls")
  const expired = await trace({ path: "/api" }, items, {
    summary: certificate({ notAfter: "2021-01-01T00:00:00Z" }),
  })
  expect(expired.entries[0].stages[3].state).toBe("unknown")
  expect(expired.entries[0].stages[3].items[0].state).toBe("failed")
  const none = await trace({ path: "/api" }, [
    ...base,
    ingress("api", { path: "/api", secret: "" }),
    ingress("root", { className: "nginx" }),
  ])
  expect(none.words).toContain("No Ingress that was read sets a Secret")
})

it("a rule with a custom filter is not Broken without backends, but undeterminable", async () => {
  const filters = [
    {
      type: "ExtensionRef",
      extensionRef: { group: "x", kind: "HTTPRouteFilter", name: "direct" },
    },
  ]
  for (const rule of [
    { filters },
    { filters, ...toWeb },
    { backendRefs: [{ ...toWeb.backendRefs[0], filters }] },
  ]) {
    const { states, words } = await trace({}, [
      ...base,
      gateway([https]),
      httpRoute("web", rule),
    ])
    expect(states[0]).toContain("rule unknown")
    expect(words).toContain("extension filter HTTPRouteFilter direct")
  }
})

it("when HTTPRoutes are not fully read, does not say Broken for no rule matching the entry point", async () => {
  const items = [
    ...base,
    gateway([https]),
    httpRoute("web", {
      ...toWeb,
      matches: [{ path: { type: "PathPrefix", value: "/other" } }],
    }),
  ]
  const whole = await trace({ path: "/cart" }, items)
  expect(whole.states[0]).toContain("rule failed")
  const { states, words } = await trace({ path: "/cart" }, items, {
    deny: ["HTTPRoute *"],
    namespaces: ["shop"],
  })
  expect(states[0]).toContain("rule unknown")
  expect(words).toContain("No HTTPRoute that was read on this listener")
})

it("when the IngressClass cannot be read, says its existence is unchecked, as Cannot tell", async () => {
  const { states, words } = await trace({}, [...base, ingress("web")], {
    deny: ["IngressClass"],
  })
  expect(states).toEqual(["rule unknown, port done, endpoints done, tls done"])
  expect(words).toContain(
    "IngressClass traefik could not be read, so whether it exists was not checked",
  )
})
