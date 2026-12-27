import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  BUDGET_KIND,
  budgetOf,
  DONE,
  FORBIDDEN,
  nodeWorld,
  ownedBy,
  podOf,
  refusedRead,
} from "@/adapter/in/hooks/tests/node-drain-world"
import { useChangeQueue } from "@/adapter/in/hooks/useChangeQueue"
import { useNodeDrain } from "@/adapter/in/hooks/useNodeDrain"
import { drainPlan } from "@/domain/drain-plan"
import type { ClusterApi } from "@/port/cluster-api"

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 23, 12))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

type World = ReturnType<typeof nodeWorld>
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const all = (items: unknown[]) => ({ items, error: "", truncated: false })

function show({ world, api, ...rest }: World) {
  const onChanged = vi.fn()
  // Progression of the rendered rows.
  const tones: (string | undefined)[] = []
  const { result, rerender } = renderHook(
    ({ readOnly }) => {
      const queue = useChangeQueue(readOnly)
      const drain = useNodeDrain({
        api: api as unknown as ClusterApi,
        connectionId: "c1",
        kinds: [BUDGET_KIND],
        kindList: { unread: false, error: "", failed: [] },
        refusals: new Map(),
        reconnects: 0,
        queue,
        until: null,
        copies: new Set(),
        onChanged,
      })
      tones.push(drain.result?.tone)
      return { queue, drain }
    },
    { initialProps: { readOnly: false } },
  )
  const plan = drainPlan("n1", {
    pods: all(world.pods),
    budgets: all(world.budgets),
    volumes: all([]),
    nodes: all(world.nodes),
  })
  if (!plan) throw new Error("no plan")
  return {
    ...rest,
    world,
    api,
    onChanged,
    tones,
    start: async (name = "n1") => {
      let started = false
      await act(async () => {
        started = result.current.drain.start({ name, uid: `uid-${name}` }, plan)
      })
      return started
    },
    drain: () => result.current.drain,
    queue: () => result.current.queue,
    text: () => result.current.drain.result?.text,
    states: () => result.current.queue.items.map(({ state }) => state),
    setReadOnly: (readOnly: boolean) => rerender({ readOnly }),
  }
}

it("cordons, then evicts only the Pods in the plan with uid and batch mark, and watches until they are gone", async () => {
  const shown = show(
    nodeWorld({
      pods: [
        podOf("a", "web"),
        podOf("d", "agent", {
          metadata: { ownerReferences: ownedBy("DaemonSet") },
        }),
      ],
    }),
  )
  expect(await shown.start()).toBe(true)
  await pass(2_000)
  const [, target, change] = shown.api.changeObject.mock.calls[0]
  expect(target).toMatchObject({ name: "n1", uid: "uid-n1" })
  expect(change).toMatchObject({
    patch: { body: { spec: { unschedulable: true } } },
    batch: { label: "Drain n1 (1 pod)" },
  })
  expect(shown.api.evictPod.mock.calls).toEqual([
    [
      "c1",
      expect.objectContaining({ name: "a", uid: "uid-a" }),
      (change as { batch: unknown }).batch,
    ],
  ])
  expect(shown.api.changeObject.mock.invocationCallOrder[0]).toBeLessThan(
    shown.api.evictPod.mock.invocationCallOrder[0],
  )
  expect(shown.text()).toBe(
    "Drained n1. It was left cordoned. 1 DaemonSet pod stays.",
  )
  expect(shown.drain().busy).toBeNull()
  expect(shown.onChanged).toHaveBeenCalled()
})

it("evicts nothing when cordon fails", async () => {
  const shown = show(nodeWorld({ pods: [podOf("a", "web")] }))
  shown.api.changeObject.mockResolvedValue({ kind: "unanswered", error: "no" })
  await shown.start()
  await pass(60_000)
  expect(shown.api.evictPod).not.toHaveBeenCalled()
  expect(shown.drain().result).toMatchObject({ tone: "failed" })
  expect(shown.text()).toContain("Nothing was evicted")
})

it("evicts 5 Pods waiting on a PodDisruptionBudget with 1 allowed disruption in turn over 12 minutes, without piling up rejected requests", async () => {
  const names = ["a", "b", "c", "d", "e"]
  const shown = show(
    nodeWorld({
      pods: names.map((name) => podOf(name, "web")),
      budgets: [budgetOf("web", 1)],
    }),
  )
  await shown.start()
  await pass(4_000)
  expect(shown.api.evictPod).toHaveBeenCalledTimes(1)
  expect(shown.text()).toBe(
    "Draining n1: 4 of 5 pods left, 4 waiting for PodDisruptionBudget web",
  )
  expect(shown.queue().leaves).toBe("Node n1 stays cordoned.")
  for (const _ of names.slice(1)) {
    // 3 minutes until the recreated Pod starts running. The reason text does not change in the
    // meantime.
    await pass(3 * 60_000)
    shown.world.budgets[0].status.disruptionsAllowed = 1
    await pass(6_000)
  }
  expect(shown.api.evictPod).toHaveBeenCalledTimes(5)
  expect(shown.states()).toEqual(Array(6).fill("done"))
  expect(shown.text()).toBe("Drained n1. It was left cordoned.")
})

it("limits the per-minute reads while waiting to 26 in total for Pods and PodDisruptionBudgets", async () => {
  const shown = show(
    nodeWorld({ pods: [podOf("a", "web")], budgets: [budgetOf("web", 0)] }),
  )
  await shown.start()
  await pass(60_000)
  const before = shown.api.readObjects.mock.calls.length
  await pass(60_000)
  expect(shown.api.readObjects.mock.calls.length - before).toBeLessThanOrEqual(
    26,
  )
})

it("does not stop on a single failed read, and relies on the API server's answer without permission", async () => {
  const blocked = { pods: [podOf("a", "web")], budgets: [budgetOf("web", 0)] }
  for (const failure of [
    refusedRead(null, "timed out"),
    refusedRead(503, "down"),
    refusedRead(429, "busy"),
  ]) {
    const shown = show(nodeWorld(structuredClone(blocked)))
    await shown.start()
    shown.world.failing.PodDisruptionBudget = failure
    await pass(4_000)
    expect(shown.states()).toEqual(["done", "waiting"])
    expect(shown.queue().items[1].line?.text).toContain(failure.error)
    shown.world.failing.PodDisruptionBudget = undefined
    shown.world.budgets[0].status.disruptionsAllowed = 1
    await pass(4_000)
    expect(shown.states()).toEqual(["done", "done"])
    cleanup()
  }
  const world = nodeWorld(structuredClone(blocked))
  world.world.failing.PodDisruptionBudget = refusedRead(403, "forbidden")
  const shown = show(world)
  await shown.start()
  await pass(4_000)
  expect(shown.states()).toEqual(["done", "failed"])
  expect(shown.queue().items[1].line?.detail).toContain(
    "The disruption budget web needs 2 healthy pods",
  )
})

it("sends nothing more once the first one shows there is no eviction permission, and continues if the reason is specific to that Pod", async () => {
  const pods = () => [podOf("a", "x"), podOf("b", "y"), podOf("c", "z")]
  const shown = show(nodeWorld({ pods: pods() }))
  shown.world.evict = () => FORBIDDEN
  await shown.start()
  await pass(4_000)
  expect(shown.api.evictPod).toHaveBeenCalledTimes(1)
  expect(shown.states()).toEqual(["done", "failed", "notSent", "notSent"])
  expect(shown.text()).toBe(
    "The drain of n1 stopped. 3 pods were not evicted. The node was left cordoned.",
  )
  cleanup()
  const hooked = show(nodeWorld({ pods: pods() }))
  hooked.world.evict = (name) =>
    name === "a"
      ? { ...FORBIDDEN, error: 'admission webhook "x" denied the request' }
      : null
  await hooked.start()
  await pass(4_000)
  expect(hooked.states()).toEqual(["done", "failed", "done", "done"])
})

it("sends nothing more when stopped or made Read-only, and writes that the Node stays cordoned", async () => {
  for (const how of ["stop", "readOnly"] as const) {
    const shown = show(
      nodeWorld({ pods: [podOf("a", "web")], budgets: [budgetOf("web", 0)] }),
    )
    await shown.start()
    await pass(1_000)
    expect(shown.drain().isDraining("n1")).toBe(true)
    act(() => {
      if (how === "stop") shown.queue().stop()
      else shown.setReadOnly(true)
    })
    shown.world.budgets[0].status.disruptionsAllowed = 1
    await pass(60_000)
    expect(shown.api.evictPod).not.toHaveBeenCalled()
    expect(shown.text()).toBe(
      "The drain of n1 stopped. 1 pod was not evicted. The node was left cordoned.",
    )
    expect(shown.drain().isDraining("n1")).toBe(false)
    cleanup()
  }
})

it("returns why it cannot start while another operation is running and until the previous Node's Pods are gone", async () => {
  const shown = show(nodeWorld({ pods: [podOf("a", "x")] }))
  let finish = () => {}
  await act(async () => {
    shown.queue().start(
      [
        {
          target: {
            kind: BUDGET_KIND,
            namespace: "shop",
            name: "other",
            uid: "u",
          },
          done: "",
          send: () =>
            new Promise((resolve) => {
              finish = () => resolve(DONE)
            }),
        },
      ],
      { stopOnFailure: false, id: "other" },
    )
  })
  expect(shown.drain().busy).toContain("Other changes")
  expect(await shown.start()).toBe(false)
  // A plan that could not be started is not shown as if running.
  expect(shown.drain().result).toBeNull()
  await act(async () => finish())
  // The eviction was accepted, but the Pod has not finished yet.
  shown.world.evict = () => {
    const [pod] = shown.world.pods
    pod.metadata.deletionTimestamp = "2026-12-23T00:00:00Z"
    return DONE
  }
  expect(await shown.start()).toBe(true)
  await pass(2_000)
  expect(shown.queue().remaining).toBe(0)
  expect(shown.text()).toBe("Draining n1: 1 of 1 pod left, 1 terminating")
  expect(shown.drain().busy).toContain("still stopping")
  // After everything is sent, Uncordon is not blocked.
  expect(shown.drain().isDraining("n1")).toBe(false)
  // Stops reading if nothing changes for 10 minutes, and does not say it is done. It can be checked
  // again.
  await pass(11 * 60_000)
  expect(shown.drain().result).toMatchObject({ tone: "note" })
  expect(shown.text()).toContain("Stopped checking")
  shown.world.pods = []
  await act(async () => shown.drain().result?.onCheckAgain?.())
  expect(shown.text()).toBe("Drained n1. It was left cordoned.")
})

it("draws no failure row counted from a stale list right after the last eviction completes", async () => {
  for (const delay of [100, 3_000]) {
    const shown = show(
      nodeWorld({ pods: ["a", "b", "c"].map((name) => podOf(name, name)) }),
    )
    const { evictPod } = shown.api
    const evict = evictPod.getMockImplementation()
    evictPod.mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, delay))
      return evict ? evict(...args) : DONE
    })
    await shown.start()
    await pass(30_000)
    expect(shown.text()).toBe("Drained n1. It was left cordoned.")
    expect(shown.tones).not.toContain("failed")
    // When cordoned and when finished.
    expect(shown.onChanged).toHaveBeenCalledTimes(2)
    cleanup()
  }
})

it("does not give up on waiting Pods, even after 10 minutes without change, while earlier evicted Pods are terminating within their grace period", async () => {
  const shown = show(
    nodeWorld({
      pods: [podOf("a", "web"), podOf("b", "web")],
      budgets: [budgetOf("web", 1)],
    }),
  )
  // Even after eviction is accepted, the 1-hour grace period does not end.
  shown.world.evict = (name) => {
    const pod = shown.world.pods.find(({ metadata }) => metadata.name === name)
    if (pod)
      pod.metadata.deletionTimestamp = new Date(
        Date.now() + 3_600_000,
      ).toISOString()
    shown.world.budgets[0].status.disruptionsAllowed = 0
    return DONE
  }
  await shown.start()
  await pass(30 * 60_000)
  expect(shown.states()).toEqual(["done", "done", "waiting"])
  // If it has not finished after the deadline, gives up 10 minutes from then.
  await pass(45 * 60_000)
  expect(shown.states()).toEqual(["done", "done", "failed"])
  expect(shown.api.evictPod).toHaveBeenCalledTimes(1)
})

it("resends with growing intervals a Pod that keeps being rejected regardless of PodDisruptionBudgets, and gives up after 10 minutes", async () => {
  const shown = show(nodeWorld({ pods: [podOf("a", "web")] }))
  shown.world.evict = () => ({
    kind: "rejected",
    code: 429,
    error: "too many requests",
    conflict: false,
    replaced: false,
    changed: false,
    causes: [],
  })
  await shown.start()
  await pass(12 * 60_000)
  expect(shown.states()).toEqual(["done", "failed"])
  // As many failure rows appear in the Operation Log as sends.
  expect(shown.api.evictPod.mock.calls.length).toBeLessThanOrEqual(5)
})
