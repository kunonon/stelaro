import { expect, it } from "vitest"
import {
  entryAddresses,
  requestText,
  routeBackends,
  routeProblem,
  routeResult,
  trustText,
} from "@/domain/route-test"

const answered = {
  kind: "answered" as const,
  status: 200,
  answerMs: 12,
  resolved: null,
  headers: [],
  redirect: null,
  certificate: null,
}

it("distinguishes success, answered and failed by status code", () => {
  expect(routeResult(answered)).toEqual({
    state: "ok",
    result: "200 OK",
    ms: 12,
    evidence: [],
  })
  expect(routeResult({ ...answered, status: 404 }).state).toBe("answered")
  expect(routeResult({ ...answered, status: 503 }).state).toBe("failed")
  expect(routeResult({ ...answered, status: 299 }).result).toBe("299")
})

it("does not guess why it cannot be reached; shows the destination and resolved IP as grounds", () => {
  expect(routeResult({ kind: "unreachable" })).toEqual({
    state: "failed",
    result: "Not reachable from this computer",
    ms: null,
    evidence: [],
  })
  expect(
    routeResult({
      ...answered,
      status: 302,
      redirect: "https://login.example.com/",
      resolved: "192.0.2.1",
    }).evidence,
  ).toEqual([
    "Redirects to https://login.example.com/. Not followed.",
    "This computer's DNS resolved the address to 192.0.2.1.",
  ])
})

it("gives the reason the certificate is not trusted", () => {
  expect(trustText({ info: null, problem: null })).toBe(
    "Trusted by this computer.",
  )
  expect(
    trustText({
      info: null,
      problem: { cause: { kind: "nameMismatch" }, message: "x" },
    }),
  ).toContain("not valid for this host")
  expect(
    trustText({ info: null, problem: { cause: null, message: "bad purpose" } }),
  ).toContain("bad purpose")
})

it("checks host, path and entry point, writing only non-default ports in the URL", () => {
  expect(
    routeProblem({ host: "a.example", path: "/a?b=1" }, "10.0.0.1", 80),
  ).toBe("")
  expect(routeProblem({ host: "a.example", path: "/" }, "", null)).toBe("")
  for (const [host, path, address, port] of [
    ["", "/", "10.0.0.1", 80],
    ["*.example", "/", "10.0.0.1", 80],
    ["a.example", "a", "10.0.0.1", 80],
    ["a.example", "/a b", "10.0.0.1", 80],
    ["a.example", "/", "http://x", 80],
    ["a.example", "/", "10.0.0.1", null],
  ] as const)
    expect(routeProblem({ host, path }, address, port)).not.toBe("")
  const request = { scheme: "https" as const, host: "a.example", path: "/x" }
  expect(requestText(request, 443)).toBe("GET https://a.example/x")
  expect(requestText(request, 8443)).toBe("GET https://a.example:8443/x")
})

it("reads entry addresses from Ingress and Gateway status", () => {
  expect(
    entryAddresses({
      status: {
        loadBalancer: {
          ingress: [{ ip: "10.0.0.1" }, { hostname: "lb.example" }],
        },
      },
    }),
  ).toEqual(["10.0.0.1", "lb.example"])
  expect(
    entryAddresses({ status: { addresses: [{ value: "10.0.0.2" }] } }),
  ).toEqual(["10.0.0.2"])
  expect(entryAddresses({})).toEqual([])
})

it("picks only Services of HTTPRoute rules matching the path", () => {
  const backendRefs = (name: string) => [{ name, port: 80 }]
  const route = {
    metadata: { namespace: "shop" },
    spec: {
      rules: [
        {
          matches: [{ path: { type: "PathPrefix", value: "/api" } }],
          backendRefs: backendRefs("api"),
        },
        {
          matches: [{ path: { type: "Exact", value: "/" } }],
          backendRefs: backendRefs("home"),
        },
        {
          backendRefs: [
            { name: "all", port: 80, namespace: "other" },
            { name: "x", kind: "Other", group: "example.com" },
          ],
        },
      ],
    },
  }
  const names = (path: string) =>
    routeBackends(route, path).map(
      ({ namespace, service }) => `${namespace}/${service}`,
    )
  expect(names("/api/v1?a=/")).toEqual(["shop/api", "other/all"])
  expect(names("/apix")).toEqual(["other/all"])
  expect(names("/")).toEqual(["shop/home", "other/all"])
})
