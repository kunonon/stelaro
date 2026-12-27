import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { accessMemory } from "@/adapter/in/hooks/access-memory"
import {
  type BulkContext,
  QUEUE_BUSY,
  useBulkChange,
} from "@/adapter/in/hooks/useBulkChange"
import type { BulkAction, BulkItem } from "@/domain/bulk-change"
import type { QueuedChange } from "@/domain/change"
import { POD_KIND, RESOURCE_KINDS, type ResourceKind } from "@/domain/resource"
import type { WriteAccess } from "@/domain/write-access"

afterEach(cleanup)

const DEPLOYMENT = RESOURCE_KINDS.find(
  ({ kind }) => kind === "Deployment",
) as ResourceKind
const item = (name: string, namespace = "shop", kind = POD_KIND): BulkItem => ({
  kind,
  namespace,
  name,
  uid: `uid-${name}`,
})
const ALL: WriteAccess = {
  kind: "writable",
  scope: { kind: "all" },
  until: null,
}
const rule = (...verbs: string[]) => ({
  verbs,
  apiGroups: ["*"],
  resources: ["*"],
  resourceNames: [],
})

async function show(
  action: BulkAction,
  items: BulkItem[],
  {
    access = ALL,
    remaining = 0,
    objects = {} as Record<string, unknown[]>,
    rules = (_: string | null) => [rule("*")],
    // Lists to reject ("Service store")
    refused = [] as string[],
  } = {},
) {
  const readObjects = vi.fn(
    async (
      _: string,
      kind: ResourceKind,
      { namespace }: { namespace?: string },
    ) =>
      refused.includes(`${kind.kind} ${namespace}`)
        ? { kind: "refused", code: 403, error: "forbidden", retryable: false }
        : {
            kind: "read",
            readAt: 1,
            table: {
              columns: [],
              truncated: false,
              rows: (objects[`${kind.kind} ${namespace ?? "*"}`] ?? []).map(
                (object) => ({ object }),
              ),
            },
          },
  )
  const start = vi.fn(
    (_: QueuedChange[], __: { stopOnFailure: boolean; label?: string }) => true,
  )
  const deleteObject = vi.fn()
  const changeObject = vi.fn()
  const context = {
    api: {
      readObjects,
      deleteObject,
      changeObject,
      ownRules: async (_: string, namespace: string | null) => ({
        kind: "read",
        readAt: 1,
        rules: rules(namespace),
        incomplete: false,
      }),
    },
    connectionId: "c1",
    connectionName: "dev",
    kinds: RESOURCE_KINDS,
    kindList: { unread: false, error: "", failed: [] },
    refusals: new Map(),
    reconnects: 0,
    active: true,
    brief: (reason: string) => reason,
    access,
    ownAccess: accessMemory(),
    queue: { remaining, start },
  } as unknown as BulkContext
  const { result } = renderHook(() => useBulkChange(context, action, items))
  await act(async () => {})
  return {
    tool: () => result.current,
    start,
    readObjects,
    deleteObject,
    changeObject,
  }
}
const problems = (tool: ReturnType<typeof useBulkChange>) =>
  tool.groups.flatMap(({ items }) => items.map(({ problem }) => problem))

it("reads once per namespace and attaches reasons to out-of-scope and known-unpermitted items before sending", async () => {
  const { tool, start, readObjects } = await show(
    "delete",
    [item("a"), item("b"), item("c", "store")],
    { rules: (namespace) => [rule(namespace === "shop" ? "*" : "list")] },
  )
  // Pods and Services, once each in 2 namespaces
  expect(readObjects).toHaveBeenCalledTimes(4)
  expect(tool().groups.map(({ namespace }) => namespace)).toEqual([
    "shop",
    "store",
  ])
  expect(problems(tool())).toEqual([
    null,
    null,
    "You are not allowed to delete pods in namespace store.",
  ])
  expect(tool().confirm).toBe("Delete 2 pods")
  expect(tool().onStart()).toBe(true)
  const [queue, options] = start.mock.calls[0]
  expect(queue.map(({ skip }) => skip)).toEqual([
    undefined,
    undefined,
    "You are not allowed to delete pods in namespace store.",
  ])
  expect(options).toEqual({ stopOnFailure: false, label: "Delete 3 pods" })

  const scoped = await show("delete", [item("a"), item("c", "store")], {
    access: {
      kind: "writable",
      scope: { kind: "namespace", name: "shop" },
      until: null,
    },
  })
  expect(problems(scoped.tool())).toEqual([
    null,
    "Writable only in shop. This resource is in store.",
  ])
})

it("with many namespaces, reads the whole once", async () => {
  const items = ["a", "b", "c", "d", "e", "f"].map((name) => item(name, name))
  const { readObjects } = await show("delete", items)
  expect(readObjects.mock.calls.map((call) => call[2].namespace)).toEqual([
    undefined,
    undefined,
  ])
})

it("restart does not send paused ones and sends the rest one by one as one group", async () => {
  const object = (name: string, paused: boolean) => ({
    metadata: { uid: `uid-${name}` },
    spec: { replicas: 1, paused },
    status: {},
  })
  const { tool, start, changeObject } = await show(
    "restart",
    [item("web", "shop", DEPLOYMENT), item("api", "shop", DEPLOYMENT)],
    {
      objects: {
        "Deployment shop": [object("web", false), object("api", true)],
      },
    },
  )
  expect(problems(tool())).toEqual([
    null,
    "This deployment is paused. Resume it before restarting.",
  ])
  tool().onStart()
  await start.mock.calls[0][0][0].send()
  expect(changeObject).toHaveBeenCalledWith(
    "c1",
    expect.objectContaining({ name: "web", uid: "uid-web" }),
    expect.objectContaining({
      patch: expect.objectContaining({ type: "merge" }),
      batch: expect.objectContaining({ label: "Restart 2 deployments" }),
    }),
  )
})

it("does not start while another sequential change runs or when nothing can be sent", async () => {
  const busy = await show("delete", [item("a")], { remaining: 2 })
  expect(busy.tool().blocked).toBe(QUEUE_BUSY)
  expect(busy.tool().onStart()).toBe(false)
  expect(busy.start).not.toHaveBeenCalled()

  const denied = await show("delete", [item("a")], { rules: () => [] })
  expect(denied.tool().blocked).toBe("None of these can be deleted here.")
  expect(denied.tool().onStart()).toBe(false)
})

it("when only one namespace is rejected, shows it with the reason, not saying too many", async () => {
  const items = [item("a"), item("b", "store")]
  const services = await show("delete", items, { refused: ["Service store"] })
  expect(services.tool().notes).toContain(
    "Could not check Services in store: forbidden",
  )
  expect(services.tool().notes.join()).not.toContain("too many")
  const pods = await show("delete", items, { refused: ["Pod store"] })
  expect(pods.tool().notes).toContain(
    "Could not check what this affects in store: forbidden",
  )
})
