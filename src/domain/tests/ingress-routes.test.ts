import { expect, it } from "vitest"
import {
  type BackendRead,
  backendServices,
  ingressRoutes,
  routeStatus,
} from "@/domain/ingress-routes"

const backend = (name: string, port: object = { number: 80 }) => ({
  service: { name, port },
})
const path = (path: string, name: string, pathType = "Prefix") => ({
  path,
  pathType,
  backend: backend(name),
})

it("puts each route on its own row, and the default backend on one row too", () => {
  const routes = ingressRoutes({
    spec: {
      defaultBackend: backend("fallback", { name: "http" }),
      tls: [{ hosts: ["shop.example.com", "*.api.example.com"] }],
      rules: [
        {
          host: "shop.example.com",
          http: { paths: [path("/", "web"), path("/api", "api", "Exact")] },
        },
        { host: "v1.api.example.com", http: { paths: [path("/", "web")] } },
        { host: "a.v1.api.example.com", http: { paths: [path("", "web")] } },
        { host: "*.example.com", http: { paths: [path("/", "web")] } },
        {
          http: {
            paths: [
              {
                path: "/static",
                pathType: "ImplementationSpecific",
                backend: {
                  resource: { apiGroup: "x", kind: "StorageBucket", name: "s" },
                },
              },
            ],
          },
        },
        {
          host: "re.example.com",
          http: { paths: [path("/v[0-9]+", "web", "ImplementationSpecific")] },
        },
        { host: "bare.example.com" },
      ],
    },
  })
  expect(
    routes.map(({ host, path, pathType, backend }) => [
      host,
      path,
      pathType,
      backend?.service || backend?.resource,
      backend?.port,
    ]),
  ).toEqual([
    ["shop.example.com", "/", "Prefix", "web", 80],
    ["shop.example.com", "/api", "Exact", "api", 80],
    ["v1.api.example.com", "/", "Prefix", "web", 80],
    ["a.v1.api.example.com", "", "Prefix", "web", 80],
    ["*.example.com", "/", "Prefix", "web", 80],
    ["*", "/static", "ImplementationSpecific", "StorageBucket s", null],
    ["re.example.com", "/v[0-9]+", "ImplementationSpecific", "web", 80],
    // A rule without http goes to the default backend.
    ["bare.example.com", "", "", "fallback", "http"],
    ["", "", "", "fallback", "http"],
  ])
  expect(routes.map(({ kind }) => kind).lastIndexOf("path")).toBe(7)
  // Null for rows that cannot be narrowed to one URL (wildcard, no host, regular expression,
  // default backend).
  expect(
    routes.map(({ target }) =>
      target ? `${target.scheme}://${target.host}${target.path}` : null,
    ),
  ).toEqual([
    "https://shop.example.com/",
    "https://shop.example.com/api",
    "https://v1.api.example.com/",
    // A wildcard certificate applies to one level only.
    "http://a.v1.api.example.com/",
    null,
    null,
    null,
    "http://bare.example.com/",
    null,
  ])
  expect(backendServices(routes)).toEqual(["api", "fallback", "web"])
})

const service = (spec: object): BackendRead => ({
  kind: "read",
  service: { metadata: { name: "web", namespace: "shop" }, spec },
})
const web = service({ ports: [{ name: "http", port: 80, targetPort: 8080 }] })
const slice = (name: string, ready: boolean[], port = "http") => ({
  metadata: { labels: { "kubernetes.io/service-name": name } },
  ports: [{ name: port, port: 8080, protocol: "TCP" }],
  endpoints: ready.map((ready, at) => ({
    addresses: [`10.0.0.${at}`],
    conditions: { ready },
    targetRef: { kind: "Pod", uid: `${name}-${at}` },
  })),
})
const statusOf = (
  found: BackendRead | undefined,
  slices: unknown[] | { reason: string } = [],
  port: number | string | null = 80,
  truncated = false,
) =>
  routeStatus(
    { service: "web", port, resource: "" },
    {
      services: new Map(found ? [["web", found]] : []),
      slices: Array.isArray(slices) ? { items: slices, truncated } : slices,
    },
  )

it("counts ready endpoints only for the port of that Service", () => {
  const slices = [slice("web", [true, false]), slice("other", [true, true])]
  expect(statusOf(web, slices)).toEqual({ text: "1 of 2", problem: false })
  expect(statusOf(web, slices, "http")?.text).toBe("1 of 2")
})

it("states neither the number of endpoints nor their absence when the EndpointSlice list is cut off by the limit", () => {
  for (const slices of [[], [slice("web", [true])]])
    expect(statusOf(web, slices, 80, true)).toEqual({
      text: "Cannot be determined",
      problem: false,
      reason: expect.stringContaining("EndpointSlices were read"),
    })
})

it("shows a missing Service, a missing port and zero endpoints as problems", () => {
  const problem = (text: string) => ({ text, problem: true })
  expect(statusOf({ kind: "missing" })).toEqual(problem("Service not found"))
  expect(statusOf(web, [], 81)).toEqual(
    problem("Port 81 is not in this Service"),
  )
  expect(statusOf(web, [], "grpc")).toEqual(
    problem("Port grpc is not in this Service"),
  )
  expect(statusOf(web, [slice("web", [false])])).toEqual(
    problem("0 ready endpoints"),
  )
  // A destination whose port cannot be resolved is not counted even if ready.
  expect(statusOf(web, [slice("web", [true], "other")])).toEqual(
    problem("0 ready endpoints"),
  )
  expect(routeStatus(null, null)).toEqual(problem("No backend"))
})

it("says undecidable when unreadable, neither missing nor zero", () => {
  const unknown = {
    text: "Cannot be determined",
    problem: false,
    reason: "forbidden",
  }
  expect(statusOf({ kind: "unread", reason: "forbidden" })).toEqual(unknown)
  expect(statusOf(web, { reason: "forbidden" })).toEqual(unknown)
  // A missing Service or a missing port is known even when the EndpointSlice cannot be read.
  expect(statusOf({ kind: "missing" }, { reason: "forbidden" })?.text).toBe(
    "Service not found",
  )
  expect(statusOf(web, { reason: "forbidden" }, 81)?.problem).toBe(true)
  // Does not call a Service that has not been read yet missing.
  expect(statusOf(undefined)?.text).toBe("Checking…")
})

it("does not count endpoints for ExternalName Services or non-Service targets", () => {
  expect(
    statusOf(service({ type: "ExternalName", externalName: "db.example.com" })),
  ).toEqual({ text: "External name: db.example.com", problem: false })
  expect(
    routeStatus({ service: "", port: null, resource: "StorageBucket s" }, null),
  ).toBeNull()
})
