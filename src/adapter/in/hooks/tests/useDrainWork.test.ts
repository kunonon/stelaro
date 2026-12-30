import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  BUDGET_KIND,
  budgetOf,
  nodeOf,
  nodeWorld,
  podOf,
  refusedRead,
} from "@/adapter/in/hooks/tests/node-drain-world"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import { useDrainWork } from "@/adapter/in/hooks/useDrainWork"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { useNodeStuck } from "@/adapter/in/hooks/useNodeStuck"
import { useUpgradeView } from "@/adapter/in/hooks/useUpgradeView"
import { OUT_OF_SERVICE } from "@/domain/node-change"
import { NODE_KIND } from "@/domain/resource"

afterEach(cleanup)

type World = ReturnType<typeof nodeWorld>
const settle = () => act(async () => {})

async function open(
  { world, api }: World,
  extra: Partial<DetailWorkContext> = {},
) {
  const start = vi.fn(() => true)
  const closeWork = vi.fn()
  const context = (more: Partial<DetailWorkContext> = {}) =>
    ({
      api,
      connectionId: "c1",
      connectionName: "dev",
      target: { kind: NODE_KIND, namespace: null, name: "n1" },
      // Right after opening from the row menu, the object has not been read yet
      object: null,
      kinds: [BUDGET_KIND],
      kindList: { unread: false, error: "", failed: [] },
      refusals: new Map(),
      reconnects: 0,
      active: true,
      readOnly: false,
      open: "drain",
      brief: (reason: string) => reason,
      nodeDrain: { start, busy: null, until: null, copies: new Set() },
      openRelated: () => null,
      closeWork,
      ...extra,
      ...more,
    }) as unknown as DetailWorkContext
  const { result, rerender } = renderHook(
    (props: DetailWorkContext) => useDrainWork(props),
    { initialProps: context() },
  )
  // Returns screen values even before reading finishes (null would close the opened screen)
  expect(result.current).not.toBeNull()
  await settle()
  const work = () => {
    if (!result.current) throw new Error("the screen closed")
    return result.current
  }
  return {
    world,
    api,
    start,
    closeWork,
    work,
    update: (more: Partial<DetailWorkContext>) => rerender(context(more)),
  }
}

it("reads only 5 on open and matches PodDisruptionBudgets of all namespaces on the right fields", async () => {
  const other = budgetOf("web", 0)
  const shown = await open(
    nodeWorld({
      pods: [podOf("a", "web"), podOf("b", "db")],
      budgets: [
        budgetOf("web", 0),
        // One selecting the same labels in another namespace
        { ...other, metadata: { ...other.metadata, namespace: "else" } },
      ],
    }),
  )
  expect(shown.api.readObjects.mock.calls.length).toBe(4)
  expect(shown.api.readObject.mock.calls.length).toBe(1)
  const fields = shown.api.readObjects.mock.calls.find(
    ([, { kind }]) => kind === "PodDisruptionBudget",
  )?.[2].fields
  expect(fields).toEqual(
    expect.arrayContaining([
      "metadata/namespace",
      "status/currentHealthy",
      "status/desiredHealthy",
    ]),
  )
  // The fake API returns only the requested fields, so the classification changes if fields are
  // missing
  const names = (
    group: Parameters<ReturnType<typeof shown.work>["rowsOf"]>[0],
  ) =>
    shown
      .work()
      .rowsOf(group)
      .map(({ row }) => row.name)
  expect(names("budget")).toEqual(["a"])
  expect(names("clear")).toEqual(["b"])
  expect(shown.work().rowsOf("budget")[0].facts[0]).toBe(
    "PodDisruptionBudget web allows 0 disruptions now (needs 2 healthy pods, has 2)",
  )
})

it("asks consent per group that loses something, and withdraws it if re-checking finds more Pods", async () => {
  const cache = { volumes: [{ name: "cache", emptyDir: {} }] }
  const bare = podOf("a", "web", {
    metadata: { ownerReferences: undefined },
    spec: cache,
  })
  const shown = await open(nodeWorld({ pods: [bare] }))
  expect(shown.work().consents).toEqual([
    { group: "emptyDir", count: 1, agreed: false },
    { group: "unmanaged", count: 1, agreed: false },
  ])
  act(() => shown.work().onConsent("emptyDir", true))
  expect(shown.work().blocked).toBe("Confirm what is lost first")
  act(() => shown.work().onConfirm())
  expect(shown.start).not.toHaveBeenCalled()
  act(() => shown.work().onConsent("unmanaged", true))
  expect(shown.work().blocked).toBeNull()

  shown.world.pods = [bare, podOf("b", "web", { spec: cache })]
  await act(async () => shown.work().onReadAgain())
  expect(shown.work().consents).toEqual([
    { group: "emptyDir", count: 2, agreed: false },
    { group: "unmanaged", count: 1, agreed: true },
  ])
  act(() => shown.work().onConsent("emptyDir", true))
  act(() => shown.work().onConfirm())
  expect(shown.start).toHaveBeenCalledWith(
    { name: "n1", uid: "uid-n1" },
    shown.work().plan,
  )
  expect(shown.closeWork).toHaveBeenCalled()
})

it("cannot start while another process runs or when the Node or Pods cannot be read", async () => {
  const world = nodeWorld({ pods: [podOf("a", "web")] })
  world.world.failing.Pod = refusedRead(403, "pods is forbidden")
  const shown = await open(world)
  expect(shown.work().plan).toBeNull()
  expect(shown.work().error).toContain("pods is forbidden")
  expect(shown.work().blocked).toBe("This node could not be checked")
  cleanup()
  const busy = await open(nodeWorld({ pods: [podOf("a", "web")] }), {
    nodeDrain: {
      busy: "Other changes",
      copies: new Set<string>(),
    } as unknown as DetailWorkContext["nodeDrain"],
  })
  expect(busy.work().blocked).toBe("Other changes")
})

it("reads stranded Pods of a non-Ready Node once; shows none if Ready without taints", async () => {
  const going = podOf("db-0", "db", {
    metadata: { deletionTimestamp: "2026-12-23T00:00:00Z" },
    spec: {
      volumes: [{ name: "d", persistentVolumeClaim: { claimName: "data" } }],
    },
  })
  const { world, api } = nodeWorld({ pods: [going, podOf("a", "web")] })
  world.volumes = [
    {
      metadata: { name: "pv-1" },
      spec: { claimRef: { namespace: "shop", name: "data" } },
    },
  ]
  world.attachments = [
    {
      metadata: { name: "att" },
      spec: { nodeName: "n1", source: { persistentVolumeName: "pv-1" } },
      status: { attached: true },
    },
  ]
  const context = (object: unknown) =>
    ({
      api,
      connectionId: "c1",
      target: { kind: NODE_KIND, namespace: null, name: "n1" },
      object,
      podTable: null,
      live: true,
      refusals: new Map(),
      reconnects: 0,
      isOpen: () => true,
      brief: (reason: string) => reason,
    }) as unknown as DetailContext
  const { result, rerender } = renderHook(
    (props: DetailContext) => useNodeStuck(props),
    { initialProps: context(nodeOf("n1", {}, "Unknown")) },
  )
  await settle()
  expect(result.current).toMatchObject({ ready: "Unknown", others: 1 })
  expect(result.current?.lines).toEqual([
    expect.objectContaining({
      pod: { namespace: "shop", name: "db-0" },
      volumes: [
        "PersistentVolumeClaim data, PersistentVolume pv-1, attached to this node",
      ],
    }),
  ])
  expect(api.readObjects).toHaveBeenCalledTimes(3)
  rerender(context(nodeOf("n1")))
  expect(result.current).toBeNull()
  rerender(context(nodeOf("n1", { taints: [OUT_OF_SERVICE] })))
  expect(result.current).toMatchObject({ ready: "Ready", marked: true })
})

function upgrade(
  { api }: World,
  {
    shown = true,
    version = "33" as string | null,
    kinds = [BUDGET_KIND],
    failed = [] as { groupVersion: string; reason: string }[],
  } = {},
) {
  const context = {
    api,
    connectionId: "c1",
    kind: NODE_KIND,
    kinds,
    kindList: { unread: false, error: "", failed },
    filter: (table: unknown) => table,
    live: true,
    reconnects: 0,
    isShown: () => shown,
    openDetail: () => {},
    version: version && { gitVersion: "v1.33.4", major: "1", minor: version },
    brief: (reason: string) => reason,
  } as unknown as ListViewContext
  return renderHook(() => useUpgradeView(context)).result
}

it("Upgrade counts Nodes per version and Pods left on cordoned Nodes, separating DaemonSets", async () => {
  const world = nodeWorld({
    pods: [
      podOf("a", "web"),
      podOf("d", "agent", {
        metadata: {
          ownerReferences: [
            { apiVersion: "apps/v1", kind: "DaemonSet", controller: true },
          ],
        },
      }),
    ],
    budgets: [budgetOf("web", 0)],
    nodes: [nodeOf("n1", { unschedulable: true }), nodeOf("n2")],
  })
  const view = upgrade(world)
  await settle()
  await settle()
  expect(view.current?.groups).toEqual([
    { version: "v1.33.1", nodes: ["n1", "n2"], skew: null },
  ])
  const [node] = view.current?.cordoned ?? []
  expect(node).toMatchObject({ name: "n1", daemons: 1 })
  expect(node.left?.map(({ row, facts }) => [row.name, facts])).toEqual([
    [
      "a",
      [
        "PodDisruptionBudget web allows 0 disruptions now (needs 2 healthy pods, has 2)",
      ],
    ],
  ])
  // Reads only the Pods of cordoned Nodes
  expect(
    world.api.readObjects.mock.calls
      .filter(([, { kind }]) => kind === "Pod")
      .map(([, , { fieldSelector }]) => fieldSelector),
  ).toEqual(["spec.nodeName=n1"])
})

it("Upgrade reads nothing extra unless chosen with cordoned Nodes, and does not show unread Pods as 0", async () => {
  const idle = nodeWorld({ pods: [] })
  upgrade(idle, { shown: false })
  await settle()
  expect(idle.api.readObjects).not.toHaveBeenCalled()
  upgrade(idle)
  await settle()
  await settle()
  expect(idle.api.readObjects).toHaveBeenCalledTimes(1)

  const world = nodeWorld({
    pods: [podOf("a", "web")],
    nodes: [nodeOf("n1", { unschedulable: true })],
  })
  world.world.failing.Pod = refusedRead(403, "forbidden")
  const view = upgrade(world)
  await settle()
  await settle()
  expect(view.current?.cordoned[0].left).toBeNull()
  expect(view.current?.podsNote).toBe("Could not read pods: forbidden")
})

it("Upgrade reports if the PDB kind cannot be found, and says nothing on clusters without it", async () => {
  const nodes = [nodeOf("n1", { unschedulable: true })]
  const notesOf = async (options: Parameters<typeof upgrade>[1]) => {
    const view = upgrade(
      nodeWorld({ pods: [podOf("a", "web")], nodes }),
      options,
    )
    await settle()
    await settle()
    return view.current?.notes
  }
  const failed = [{ groupVersion: "policy/v1", reason: "timed out" }]
  expect(await notesOf({ kinds: [], failed })).toEqual([
    "Could not read PodDisruptionBudgets: timed out",
  ])
  expect(await notesOf({ kinds: [] })).toEqual([])
})

it("Upgrade reads all Pods once over 5 cordoned Nodes, and counts nothing from a cut-off list", async () => {
  const names = ["n1", "n2", "n3", "n4", "n5", "n6"]
  const world = nodeWorld({
    pods: [
      podOf("a", "web"),
      podOf("b", "web", { spec: { nodeName: "n6" } }),
      podOf("c", "web", { spec: { nodeName: "else" } }),
    ],
    nodes: names.map((name) => nodeOf(name, { unschedulable: true })),
  })
  const view = upgrade(world)
  await settle()
  await settle()
  expect(world.reads("Pod")).toBe(1)
  expect(
    view.current?.cordoned.map(({ name, left }) => [
      name,
      left?.map(({ row }) => row.name),
    ]),
  ).toEqual(
    names.map((name) => [
      name,
      name === "n1" ? ["a"] : name === "n6" ? ["b"] : [],
    ]),
  )
  cleanup()

  const { readObjects } = world.api
  const cut = {
    ...world.api,
    readObjects: async (...args: Parameters<typeof readObjects>) => {
      const outcome = await readObjects(...args)
      return outcome.kind === "read" && args[1].kind === "Pod"
        ? { ...outcome, table: { ...outcome.table, truncated: true } }
        : outcome
    },
  }
  const partial = upgrade({ ...world, api: cut } as unknown as World)
  await settle()
  await settle()
  expect(partial.current?.cordoned.map(({ left }) => left)).toEqual(
    names.map(() => null),
  )
  expect(partial.current?.podsNote).toContain("Some pods are not shown")
})

it("does not start when only unevictable Pods exist, nor ask consent to lose their contents", async () => {
  const twice = podOf("a", "web", {
    metadata: { ownerReferences: undefined },
    spec: { volumes: [{ name: "cache", emptyDir: {} }] },
  })
  const other = budgetOf("web", 1)
  const shown = await open(
    nodeWorld({
      pods: [twice],
      budgets: [
        budgetOf("web", 1),
        { ...other, metadata: { ...other.metadata, name: "api" } },
      ],
    }),
  )
  expect(shown.work().rowsOf("refused")).toHaveLength(1)
  expect(shown.work().consents).toEqual([])
  expect(shown.work().blocked).toContain("None of the pods can be evicted")
})
