import { expect, it } from "vitest"
import { chooseHttpRoute, chooseIngress, prefixFits } from "@/domain/url-route"

type Path = [path: string, pathType: string, service: string]

const ingress = (
  name: string,
  rules: Record<string, Path[]>,
  extra: { annotations?: object; defaultBackend?: string } = {},
) => ({
  metadata: { namespace: "shop", name, annotations: extra.annotations },
  spec: {
    ...(extra.defaultBackend
      ? {
          defaultBackend: {
            service: { name: extra.defaultBackend, port: { number: 80 } },
          },
        }
      : {}),
    rules: Object.entries(rules).map(([host, paths]) => ({
      ...(host === "*" ? {} : { host }),
      http: {
        paths: paths.map(([path, pathType, service]) => ({
          path,
          pathType,
          backend: { service: { name: service, port: { number: 80 } } },
        })),
      },
    })),
  },
})

const pick = (items: unknown[], host: string, path: string) => {
  const { match, undecided } = chooseIngress(items, { host, path })
  return { service: match?.service ?? null, undecided }
}

it("Prefix is compared element by element split by /", () => {
  expect(
    [
      ["/foo", "/foo"],
      ["/foo", "/foo/bar"],
      ["/foo/", "/foo"],
      ["/", "/anything"],
      ["/foo", "/foobar"],
      ["/foo/bar", "/foo"],
    ].map(([prefix, path]) => prefixFits(prefix, path)),
  ).toEqual([true, true, true, true, false, false])
})

it("Ingress picks by specific host, longer path, then Exact at equal length", () => {
  const items = [
    ingress("a", {
      "*": [["/", "Prefix", "any"]],
      "*.example.com": [["/", "Prefix", "wild"]],
      "shop.example.com": [
        ["/", "Prefix", "root"],
        ["/cart", "Prefix", "cart"],
        ["/cart", "Exact", "cart-exact"],
        ["/cart/items", "Prefix", "items"],
      ],
    }),
  ]
  const chosen = (host: string, path: string) => pick(items, host, path).service
  expect(chosen("shop.example.com", "/cart/items/1")).toBe("items")
  expect(chosen("shop.example.com", "/cart")).toBe("cart-exact")
  expect(chosen("shop.example.com", "/cartoon")).toBe("root")
  expect(chosen("www.example.com", "/")).toBe("wild")
  // Ingress wildcards match only one level.
  expect(chosen("a.b.example.com", "/")).toBe("any")
  expect(pick(items, "shop.example.com", "/cart").undecided).toEqual([])
})

it("uses the default backend if no Ingress rule matches", () => {
  const items = [
    ingress(
      "a",
      { "shop.example.com": [["/cart", "Prefix", "cart"]] },
      { defaultBackend: "fallback" },
    ),
  ]
  expect(pick(items, "shop.example.com", "/other").service).toBe("fallback")
  expect(pick([ingress("a", {})], "x", "/").service).toBeNull()
})

it("in 5 cases Ingress cannot be decided from the text, gives the reason and continues with the next rule", () => {
  const host = "shop.example.com"
  const plain = ingress("a", { [host]: [["/", "Prefix", "root"]] })
  const reasons = (...items: unknown[]) => pick(items, host, "/v1/x")
  // Regular expressions and ImplementationSpecific.
  for (const path of ["/v[0-9]+/.*", "/v1"])
    expect(
      reasons(
        plain,
        ingress("b", { [host]: [[path, "ImplementationSpecific", "v"]] }),
      ),
    ).toEqual({
      service: "root",
      undecided: [expect.stringContaining("shop/b")],
    })
  // A regex of another path is known not to match.
  expect(
    reasons(
      plain,
      ingress("b", {
        [host]: [["/admin(/|$)", "ImplementationSpecific", "v"]],
      }),
    ).undecided,
  ).toEqual([])
  // Same host and path.
  expect(
    reasons(plain, ingress("c", { [host]: [["/", "Prefix", "c"]] })).undecided,
  ).toEqual(["Ingress shop/c has a rule for the same host and path."])
  // Annotations that can change routing.
  expect(
    reasons(
      ingress(
        "a",
        { [host]: [["/", "Prefix", "root"]] },
        {
          annotations: {
            "nginx.ingress.kubernetes.io/rewrite-target": "/$2",
            "example.com/owner": "web",
          },
        },
      ),
    ).undecided,
  ).toEqual([expect.stringContaining("rewrite-target")])
  // No path matches on a specific host.
  expect(
    reasons(
      ingress("a", {
        [host]: [["/admin", "Prefix", "admin"]],
        "*.example.com": [["/", "Prefix", "wild"]],
      }),
    ),
  ).toEqual({
    service: "wild",
    undecided: [expect.stringContaining("closer match")],
  })
})

const route = (
  name: string,
  hostnames: string[],
  rules: object[],
  creationTimestamp = "2026-01-01T00:00:00Z",
) => ({
  metadata: { namespace: "shop", name, creationTimestamp },
  spec: { hostnames, rules },
})
const path = (value: string, type = "PathPrefix", extra: object = {}) => ({
  path: { type, value },
  ...extra,
})
const pickRoute = (items: unknown[], host: string, url: string) => {
  const { match, undecided } = chooseHttpRoute(items, { host, path: url })
  const rule = match?.rule as { name?: string } | undefined
  return { rule: rule?.name ?? null, undecided }
}

it("HTTPRoute picks by host, Exact, longer PathPrefix, creation time, name, then rule", () => {
  const items = [
    route(
      "wild",
      ["*.example.com"],
      [{ name: "wild-exact", matches: [path("/cart", "Exact")] }],
    ),
    route(
      "shop",
      ["shop.example.com"],
      [
        { name: "all" },
        { name: "cart", matches: [path("/cart")] },
        { name: "exact", matches: [path("/cart", "Exact")] },
        { name: "again", matches: [path("/cart")] },
      ],
    ),
    route(
      "older",
      ["shop.example.com"],
      [{ name: "older", matches: [path("/cart")] }],
      "2025-01-01T00:00:00Z",
    ),
  ]
  expect(pickRoute(items, "shop.example.com", "/cart").rule).toBe("exact")
  expect(pickRoute(items, "shop.example.com", "/cart/1").rule).toBe("older")
  expect(pickRoute([items[1]], "shop.example.com", "/cart/1").rule).toBe("cart")
  expect(pickRoute(items, "shop.example.com", "/x").rule).toBe("all")
  // Gateway API wildcards match any number of levels, not the bare name.
  expect(pickRoute(items, "a.b.example.com", "/cart").rule).toBe("wild-exact")
  expect(pickRoute(items, "example.com", "/cart").rule).toBeNull()
})

it("HTTPRoute header, query, method and regex conditions are undecidable; continues with unconditional rules", () => {
  const items = [
    route(
      "shop",
      [],
      [
        { name: "plain", matches: [path("/")] },
        { name: "h", matches: [path("/", "PathPrefix", { headers: [{}] })] },
        {
          name: "q",
          matches: [path("/", "PathPrefix", { queryParams: [{}] })],
        },
        { name: "m", matches: [path("/", "PathPrefix", { method: "POST" })] },
        { name: "r", matches: [path("/v[0-9]", "RegularExpression")] },
      ],
    ),
  ]
  const { rule, undecided } = pickRoute(items, "shop.example.com", "/v1")
  expect(rule).toBe("plain")
  expect(undecided.join(" ")).toMatch(
    /regular expression.*POST method.*request headers.*query parameters/,
  )
  // Lower-priority conditional rules do not change the result.
  expect(
    pickRoute(
      [
        route(
          "shop",
          [],
          [
            { name: "long", matches: [path("/v1")] },
            {
              name: "h",
              matches: [path("/", "PathPrefix", { headers: [{}] })],
            },
          ],
        ),
      ],
      "shop.example.com",
      "/v1",
    ),
  ).toEqual({ rule: "long", undecided: [] })
})
