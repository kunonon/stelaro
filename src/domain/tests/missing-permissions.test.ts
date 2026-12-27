import { expect, it } from "vitest"
import { missingPermissions, settleWorked } from "@/domain/missing-permissions"
import type { Operation, RequestInfo } from "@/domain/operation"

const SERVER = "https://dev.example.com"
const request = (extra: Partial<RequestInfo> = {}): RequestInfo => ({
  verb: "list",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "shop",
  name: null,
  subresource: null,
  ...extra,
})
const operation = (
  id: number,
  info: Partial<RequestInfo> = {},
  extra: Partial<Operation> = {},
): Operation => ({
  id,
  kind: "api",
  context: "dev",
  connectionId: "1",
  purpose: null,
  request: request(info),
  batch: null,
  action: "GET",
  target: `${SERVER}/api/v1/namespaces/shop/pods`,
  startedAt: id,
  durationMs: 1,
  status: 403,
  auditId: null,
  answeredAt: null,
  bytes: 0,
  error: null,
  cancelled: false,
  unsent: false,
  expected: null,
  warnings: [],
  stream: false,
  ...extra,
})
const NONE = new Map<string, number>()

it("combines requests needing the same permission, not counting expected 403s, permission queries or requests without a target", () => {
  const found = missingPermissions(
    [
      operation(1),
      operation(2),
      operation(3, {}, { expected: "watch is not allowed" }),
      operation(
        4,
        { resource: "selfsubjectrulesreviews" },
        { purpose: "review" },
      ),
      operation(5, {}, { request: null }),
      // One refused to a tool behind the MCP server.
      operation(9, { resource: "secrets" }, { purpose: "mcp" }),
      operation(6, { verb: "get", name: "web" }),
      operation(7, { verb: "get", name: "db" }),
      operation(8, { resource: "nodes", namespace: null }),
      operation(9, { resource: "secrets" }, { status: 404 }),
    ],
    NONE,
  )
  expect(
    found.map(({ question, names, count }) => [question, names, count]),
  ).toEqual([
    [{ verb: "list", group: "", resource: "nodes", namespace: null }, [], 1],
    // If the name is not narrowed to one, asks without limiting the name.
    [
      { verb: "get", group: "", resource: "pods", namespace: "shop" },
      ["web", "db"],
      2,
    ],
    [{ verb: "list", group: "", resource: "pods", namespace: "shop" }, [], 2],
  ])
  expect(found[0].server).toBe(SERVER)
})

it("separates different connections even with the same server and context (the user may differ)", () => {
  const found = missingPermissions(
    [operation(1), operation(2, {}, { connectionId: "2" })],
    NONE,
  )
  expect(found.map(({ connectionId }) => connectionId)).toEqual(["2", "1"])
})

it("asks with the name when there is only one, and treats a request on a Namespace itself as an operation within that namespace", () => {
  const [found] = missingPermissions(
    [
      operation(1, {
        verb: "get",
        resource: "namespaces",
        namespace: null,
        name: "shop",
      }),
    ],
    NONE,
  )
  expect(found.question).toEqual({
    verb: "get",
    group: "",
    resource: "namespaces",
    namespace: "shop",
    name: "shop",
  })
})

it("drops requests that later succeeded, does not restore them when the success record is pushed out, and counts again if refused again", () => {
  const refused = operation(1)
  const worked = operation(2, {}, { status: 200 })
  const settled = settleWorked(NONE, [refused, worked])
  expect(missingPermissions([refused, worked], settled)).toEqual([])
  expect(settleWorked(settled, [refused])).toBe(settled)
  expect(missingPermissions([refused], settled)).toEqual([])
  expect(missingPermissions([refused, operation(3)], settled)).toHaveLength(1)
})

it("does not drop them when they succeed under another name or connection", () => {
  const refused = operation(1, { verb: "get", name: "db" })
  for (const other of [
    operation(2, { verb: "get", name: "web" }, { status: 200 }),
    operation(
      2,
      { verb: "get", name: "db" },
      { status: 200, connectionId: "2" },
    ),
    // It worked before being refused.
    operation(0, { verb: "get", name: "db" }, { status: 200 }),
  ])
    expect(
      settleWorked(
        NONE,
        [refused, other].sort((a, b) => a.id - b.id),
      ),
    ).toBe(NONE)
})
