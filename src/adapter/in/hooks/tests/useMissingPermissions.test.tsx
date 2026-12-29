import { act, cleanup, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { MissingPermissionsContext } from "@/adapter/in/hooks/operations-context"
import type { ConnectedCluster } from "@/adapter/in/hooks/useConnectedTabs"
import {
  useMissingFrom,
  useMissingPermissions,
} from "@/adapter/in/hooks/useMissingPermissions"
import type { AccessQuestion } from "@/domain/access"
import type { Operation, RequestInfo } from "@/domain/operation"

afterEach(cleanup)

const operation = (
  id: number,
  connectionId: string,
  request: Partial<RequestInfo> = {},
  status = 403,
): Operation => ({
  id,
  kind: "api",
  context: "dev",
  connectionId,
  purpose: null,
  request: {
    verb: "list",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "shop",
    name: null,
    subresource: null,
    ...request,
  },
  batch: null,
  action: "GET",
  target: "https://dev.example.com/api/v1/namespaces/shop/pods",
  startedAt: id,
  durationMs: 1,
  status,
  auditId: null,
  answeredAt: null,
  bytes: 0,
  error: null,
  cancelled: false,
  unsent: false,
  expected: null,
  warnings: [],
  stream: false,
})
const tab = (connectionId: string, minor = "37"): ConnectedCluster => ({
  id: `tab-${connectionId}`,
  name: `dev (${connectionId})`,
  access: null,
  connectionId,
  version: { gitVersion: "", major: "1", minor },
  signIn: false,
})
const read = <T,>(value: T) => ({ kind: "read" as const, readAt: 1, ...value })

async function open(
  operations: Operation[],
  connections: ConnectedCluster[],
  allowed: (id: string, question: AccessQuestion) => boolean,
) {
  const api = {
    reviewAccess: vi.fn(async (id: string, question: AccessQuestion) =>
      read({ allowed: allowed(id, question), reason: "", evaluationError: "" }),
    ),
    whoAmI: vi.fn(async (id: string) =>
      read({
        supported: true,
        username: `user-of-${id}`,
        uid: "",
        groups: [],
        extra: {},
      }),
    ),
  }
  const context = renderHook((all: Operation[]) => useMissingFrom(all), {
    initialProps: operations,
  })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MissingPermissionsContext value={context.result.current}>
      {children}
    </MissingPermissionsContext>
  )
  const { result, rerender } = renderHook(
    (tabs: ConnectedCluster[]) => useMissingPermissions(api, tabs),
    { wrapper, initialProps: connections },
  )
  await act(async () => {})
  return { api, result, context, rerender }
}

it("separates two connections with the same server and context, and asks access and username on the connection that was refused", async () => {
  const { api, result } = await open(
    [operation(1, "c1"), operation(2, "c2")],
    [tab("c1"), tab("c2")],
    () => false,
  )
  expect(result.current.clusters.map(({ title }) => title)).toEqual([
    "dev (c2)",
    "dev (c1)",
  ])
  expect(api.reviewAccess.mock.calls.map(([id]) => id).sort()).toEqual([
    "c1",
    "c2",
  ])
  for (const { connectionId, yaml } of result.current.clusters) {
    const other = connectionId === "c1" ? "c2" : "c1"
    expect(yaml).toContain(`name: user-of-${connectionId}`)
    expect(yaml).not.toContain(`user-of-${other}`)
  }
})

it("separates out those now allowed, and no longer counts them even with a 403 left in the log", async () => {
  const { api, result, context } = await open(
    [operation(1, "c1"), operation(2, "c1", { resource: "secrets" })],
    [tab("c1")],
    (_, { resource }) => resource === "pods",
  )
  const [{ entries, yaml }] = result.current.clusters
  expect(
    entries.map(({ permission, answer }) => [
      permission.question.resource,
      answer,
    ]),
  ).toEqual([
    ["secrets", "denied"],
    ["pods", "allowed"],
  ])
  expect(yaml).toContain("- secrets")
  expect(yaml).not.toContain("- pods")
  expect(context.result.current.missing).toHaveLength(1)
  expect(api.whoAmI).toHaveBeenCalledTimes(1)
  // When removed from the selection, it is not in the text either.
  act(() => result.current.choose([entries[0].permission.key], false))
  expect(result.current.clusters[0].yaml).toBeNull()
})

it("shows two or more refused entries unselected, and requests only the chosen ones", async () => {
  const { result } = await open(
    ["pods", "secrets", "nodes"].map((resource, id) =>
      operation(id, "c1", { resource }),
    ),
    [tab("c1")],
    () => false,
  )
  const shown = () => result.current.clusters[0]
  expect(shown().entries.some(({ selected }) => selected)).toBe(false)
  expect(shown().yaml).toBeNull()
  const keys = shown().entries.map(({ permission }) => permission.key)
  act(() => result.current.choose(keys, true))
  expect(shown().entries.every(({ selected }) => selected)).toBe(true)
  act(() => result.current.choose(keys.slice(1), false))
  expect(shown().yaml?.match(/resources:/g)).toHaveLength(1)
})

it("reports a closed tab's connection as undeterminable without asking through another connection", async () => {
  const { api, result } = await open(
    [operation(1, "gone")],
    [tab("c1")],
    () => false,
  )
  expect(api.reviewAccess).not.toHaveBeenCalled()
  const [{ title, entries, yaml }] = result.current.clusters
  expect(title).toBe("dev")
  expect(entries[0]).toMatchObject({
    answer: "unknown",
    reason: "The tab for this connection was closed.",
  })
  expect(yaml).toBeNull()
})

it("also asks about create for a Shell 403, and requests only the missing one", async () => {
  const exec = { verb: "get", subresource: "exec", name: "web" }
  const { result } = await open(
    [operation(1, "c1", exec), operation(2, "c2", exec)],
    [tab("c1"), tab("c2", "34")],
    (_, { verb }) => verb === "get",
  )
  const of = (id: string) =>
    result.current.clusters.find(({ connectionId }) => connectionId === id)
  expect(of("c1")?.entries[0].denied.map(({ verb }) => verb)).toEqual([
    "create",
  ])
  // Up to 1.34 connecting needs only get, so it is now allowed.
  expect(of("c2")?.entries[0].answer).toBe("allowed")
})

it("shows the reason and builds with an empty name when the username cannot be read", async () => {
  const { api, result } = await open(
    [operation(1, "c1")],
    [tab("c1")],
    () => false,
  )
  api.whoAmI.mockRejectedValueOnce("timeout")
  act(() => result.current.check())
  await act(async () => {})
  expect(result.current.clusters[0].userError).toBe("timeout")
  expect(result.current.clusters[0].yaml).toContain('name: ""')
})

it("counts it as allowed when both names are allowed by name, and requests only the remaining names when only some are", async () => {
  const secret = (name: string) => ({ verb: "get", resource: "secrets", name })
  const operations = [
    operation(1, "c1", secret("a")),
    operation(2, "c1", secret("b")),
  ]
  const all = await open(operations, [tab("c1")], (_, { name }) =>
    ["a", "b"].includes(name ?? ""),
  )
  expect(all.api.reviewAccess.mock.calls.map(([, { name }]) => name)).toEqual([
    undefined,
    "a",
    "b",
  ])
  expect(all.result.current.clusters[0].entries[0].answer).toBe("allowed")
  expect(all.context.result.current.missing).toEqual([])

  const some = await open(
    operations,
    [tab("c1")],
    (_, { name }) => name === "a",
  )
  const [{ entries, yaml }] = some.result.current.clusters
  expect(entries[0].answer).toBe("denied")
  expect(entries[0].denied.map(({ name }) => name)).toEqual(["b"])
  expect(yaml).toMatch(/resourceNames:\n\s+- b\n/)
})

it("does not ask name by name when the request without a name is also refused", async () => {
  const { api } = await open(
    [
      operation(1, "c1", { verb: "delete", name: "a" }),
      operation(2, "c1", { verb: "delete", name: null }),
    ],
    [tab("c1")],
    () => false,
  )
  expect(api.reviewAccess).toHaveBeenCalledTimes(1)
})

it("checks access and username again when a listed connection is reconnected, and not on other connections", async () => {
  const { api, result, rerender } = await open(
    [operation(1, "c1")],
    [tab("c1"), tab("c2")],
    () => false,
  )
  rerender([tab("c1"), { ...tab("c2"), reconnects: 1 }])
  await act(async () => {})
  expect(api.reviewAccess).toHaveBeenCalledTimes(1)

  api.whoAmI.mockResolvedValue(
    read({
      supported: true,
      username: "bob",
      uid: "",
      groups: [],
      extra: {},
    }),
  )
  rerender([{ ...tab("c1"), reconnects: 1 }, tab("c2")])
  // Text built with the previous user's name is removed immediately.
  expect(result.current.clusters[0].yaml).toBeNull()
  await act(async () => {})
  expect(api.reviewAccess).toHaveBeenCalledTimes(2)
  expect(result.current.clusters[0].yaml).toContain("name: bob")
})

it("shows the completed count while checking", async () => {
  const { api, result } = await open(
    [operation(1, "c1"), operation(2, "c2")],
    [tab("c1"), tab("c2")],
    () => true,
  )
  const answers: (() => void)[] = []
  api.reviewAccess.mockImplementation(
    () =>
      new Promise((resolve) =>
        answers.push(() =>
          resolve(read({ allowed: true, reason: "", evaluationError: "" })),
        ),
      ),
  )
  act(() => result.current.check())
  expect(result.current).toMatchObject({
    checking: true,
    progress: { done: 0, total: 2 },
  })
  await act(async () => answers[0]())
  expect(result.current).toMatchObject({
    checking: true,
    progress: { done: 1, total: 2 },
  })
  await act(async () => answers[1]())
  expect(result.current.checking).toBe(false)
})
