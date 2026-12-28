import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import {
  BUDGET_KIND,
  budgetOf,
  DONE,
  nodeOf,
  nodeWorld,
  podOf,
  refusedRead,
} from "@/adapter/in/hooks/tests/node-drain-world"
import type { DetailActionContext } from "@/adapter/in/hooks/useDetailActions"
import { useEvictAction } from "@/adapter/in/hooks/useEvictAction"
import { useNodeActions } from "@/adapter/in/hooks/useNodeActions"
import { OUT_OF_SERVICE } from "@/domain/node-change"
import { NODE_KIND, POD_KIND } from "@/domain/resource"

afterEach(cleanup)

type World = ReturnType<typeof nodeWorld>

function show(
  useActions: typeof useNodeActions,
  { world, api }: World,
  object: unknown,
  target: DetailActionContext["target"],
) {
  const opened: string[] = []
  let changed = 0
  const context = (more: Partial<DetailActionContext> = {}) =>
    ({
      api,
      connectionId: "c1",
      connectionName: "dev",
      target,
      object,
      kinds: [BUDGET_KIND],
      kindList: { unread: false, error: "", failed: [] },
      refusals: new Map(),
      reconnects: 0,
      readError: "",
      editing: false,
      busy: false,
      readOnly: false,
      nodeDrain: { isDraining: () => false },
      openWork: (id: string) => opened.push(id),
      onChanged: () => {
        changed += 1
      },
      onRead: () => {},
      ...more,
    }) as unknown as DetailActionContext
  const { result, rerender } = renderHook(
    (props: DetailActionContext) => useActions(props),
    { initialProps: context() },
  )
  const find = (id: string) => {
    const action = result.current.find((action) => action.id === id)
    if (!action) throw new Error(`${id} is missing`)
    return action
  }
  return {
    world,
    api,
    opened,
    changed: () => changed,
    find,
    ids: () => result.current.map(({ id }) => id),
    update: (more: Partial<DetailActionContext>) => rerender(context(more)),
    press: (id: string) => act(async () => find(id).select()),
    confirm: (id: string) => act(async () => find(id).question?.onConfirm()),
  }
}

const N1 = { kind: NODE_KIND, namespace: null, name: "n1" }
const showNode = (node: ReturnType<typeof nodeOf>) =>
  show(useNodeActions, nodeWorld({ pods: [], nodes: [node] }), node, N1)

it("swaps Cordon and Uncordon by the current state, and asks showing the target before sending", async () => {
  const shown = showNode(nodeOf("n1"))
  expect(shown.ids()).toEqual(["cordon", "drain"])
  await shown.press("cordon")
  expect(shown.api.changeObject).not.toHaveBeenCalled()
  const { question } = shown.find("cordon")
  expect(question?.question).toContain("n1")
  expect(question?.question).toContain("dev")
  shown.world.nodes = [nodeOf("n1", { unschedulable: true })]
  await shown.confirm("cordon")
  expect(shown.api.changeObject.mock.calls[0].slice(1)).toEqual([
    { ...N1, uid: "uid-n1", resourceVersion: undefined },
    { patch: { type: "merge", body: { spec: { unschedulable: true } } } },
  ])
  expect(shown.find("cordon").result).toMatchObject({
    tone: "done",
    text: "Cordoned",
  })
  cleanup()
  const cordoned = showNode(nodeOf("n1", { unschedulable: true }))
  expect(cordoned.find("cordon").label).toBe("Uncordon")
})

it("can open Drain even in read-only and does not count it as a change; Uncordon is disabled during a drain", async () => {
  const shown = showNode(nodeOf("n1", { unschedulable: true }))
  expect(shown.find("drain")).toMatchObject({ changes: false, disabled: null })
  await shown.press("drain")
  expect(shown.opened).toEqual(["drain"])
  shown.update({
    nodeDrain: {
      isDraining: (name: string) => name === "n1",
    } as unknown as DetailActionContext["nodeDrain"],
  })
  expect(shown.find("cordon").disabled).toBe("This node is being drained")
})

it("offers Mark as out of service only on Nodes that are not Ready, sends nothing until the name is typed, and verifies the re-read list and version", async () => {
  const gpu = { key: "gpu", value: "", effect: "NoSchedule" }
  const shown = showNode(nodeOf("n1", { taints: [gpu] }, "Unknown"))
  await shown.press("out-of-service")
  expect(shown.find("out-of-service").question?.notes?.join(" ")).toContain(
    "This app can't check the node is shut down",
  )
  await shown.confirm("out-of-service")
  expect(shown.api.changeObject).not.toHaveBeenCalled()
  act(() => shown.find("out-of-service").question?.input?.onChange("n1"))
  expect(shown.find("out-of-service").question?.blocked).toBeNull()
  // Other taints were added after the UI read.
  const disk = { key: "disk", value: "", effect: "NoSchedule" }
  shown.world.nodes = [nodeOf("n1", { taints: [gpu, disk] }, "Unknown")]
  await shown.confirm("out-of-service")
  expect(shown.api.changeObject.mock.calls[0].slice(1)).toEqual([
    { ...N1, uid: "uid-n1", resourceVersion: "7" },
    {
      patch: {
        type: "json",
        body: [
          {
            op: "add",
            path: "/spec/taints",
            value: [gpu, disk, OUT_OF_SERVICE],
          },
        ],
      },
      expect: [{ pointer: "/spec/taints", value: [gpu, disk] }],
    },
  ])
})

it("does not add the taint if it returns to Ready while asking", async () => {
  const shown = showNode(nodeOf("n1", {}, "Unknown"))
  await shown.press("out-of-service")
  act(() => shown.find("out-of-service").question?.input?.onChange("n1"))
  shown.world.nodes = [nodeOf("n1")]
  await shown.confirm("out-of-service")
  expect(shown.api.changeObject).not.toHaveBeenCalled()
  expect(shown.find("out-of-service").result).toMatchObject({
    tone: "failed",
    text: "The change was not sent",
    detail: "This node is Ready again",
  })
})

it("can remove the taint if it remains, even after returning to Ready", async () => {
  const marked = nodeOf("n1", { taints: [OUT_OF_SERVICE] })
  const shown = showNode(marked)
  expect(shown.find("out-of-service").label).toBe("Remove out-of-service taint")
  await shown.press("out-of-service")
  await shown.confirm("out-of-service")
  expect(shown.api.changeObject.mock.calls[0][2]).toMatchObject({
    patch: { body: [{ op: "remove", path: "/spec/taints" }] },
  })
})

it.each([
  [undefined, true, "Uncordon"],
  [true, undefined, "Cordon"],
])(
  "withdraws the Cordon or Uncordon question when someone else changes the node while asking (unschedulable %s to %s)",
  async (before, after, label) => {
    const node = (unschedulable?: boolean, labels = {}) => {
      const made = nodeOf("n1", { unschedulable })
      return { ...made, metadata: { ...made.metadata, labels } }
    }
    const shown = showNode(node(before))
    await shown.press("cordon")
    const asked = shown.find("cordon").question?.question
    expect(asked).toBeDefined()
    // A re-read that does not change the direction keeps asking.
    shown.update({ object: node(before, { zone: "a" }) })
    expect(shown.find("cordon").question?.question).toBe(asked)
    shown.update({ object: node(after) })
    expect(shown.find("cordon").question).toBeNull()
    expect(shown.find("cordon").label).toBe(label)
    shown.update({ object: node(before) })
    expect(shown.find("cordon").question).toBeNull()
  },
)

it("withdraws the out-of-service question when the taint is added or removed by someone else while asking", async () => {
  const node = (taints: object[], labels = {}) => {
    const made = nodeOf("n1", { taints }, "Unknown")
    return { ...made, metadata: { ...made.metadata, labels } }
  }
  const adding = showNode(node([]))
  await adding.press("out-of-service")
  act(() => adding.find("out-of-service").question?.input?.onChange("n1"))
  // A re-read that does not change the direction keeps the question and the typed name.
  adding.update({ object: node([], { zone: "a" }) })
  expect(adding.find("out-of-service").question?.input?.value).toBe("n1")
  adding.world.nodes = [node([OUT_OF_SERVICE])]
  adding.update({ object: node([OUT_OF_SERVICE]) })
  expect(adding.find("out-of-service").question).toBeNull()
  cleanup()

  const removing = showNode(node([OUT_OF_SERVICE]))
  await removing.press("out-of-service")
  removing.update({ object: node([OUT_OF_SERVICE], { zone: "a" }) })
  expect(removing.find("out-of-service").question?.confirm).toBe("Remove taint")
  removing.update({ object: node([]) })
  expect(removing.find("out-of-service").question).toBeNull()
})

it("does not bring the out-of-service question back when the node is Ready for a while and then not Ready again", async () => {
  const shown = showNode(nodeOf("n1", {}, "Unknown"))
  await shown.press("out-of-service")
  act(() => shown.find("out-of-service").question?.input?.onChange("n1"))
  shown.update({ object: nodeOf("n1") })
  expect(shown.ids()).not.toContain("out-of-service")
  shown.update({ object: nodeOf("n1", {}, "Unknown") })
  expect(shown.find("out-of-service").question).toBeNull()
})

const WEB = { kind: POD_KIND, namespace: "shop", name: "a" }
const showPod = (
  pod: ReturnType<typeof podOf>,
  budgets: ReturnType<typeof budgetOf>[] = [],
) => show(useEvictAction, nodeWorld({ pods: [pod], budgets }), pod, WEB)

it("shows the remaining count of the matching PodDisruptionBudget and what will be lost before sending Evict with the uid", async () => {
  const pod = podOf("a", "web", {
    spec: { volumes: [{ name: "cache", emptyDir: {} }] },
  })
  const shown = showPod(pod, [budgetOf("web", 1)])
  expect(shown.find("evict")).toMatchObject({
    primary: false,
    changes: true,
    needs: { verb: "create", subresource: "eviction" },
  })
  await shown.press("evict")
  const notes = shown.find("evict").question?.notes?.join(" ")
  expect(notes).toContain("PodDisruptionBudget web allows 1 disruption now")
  expect(notes).toContain("Its data is lost: emptyDir cache.")
  expect(notes).toContain("ReplicaSet own can create a new pod for it.")
  await shown.confirm("evict")
  expect(shown.api.evictPod.mock.calls[0][1]).toEqual({
    ...WEB,
    uid: "uid-a",
  })
  // Reports that it is gone as done, not as a failure, and re-reads the list.
  expect(shown.find("evict").result).toMatchObject({
    tone: "done",
    text: "Evicted a",
    removed: true,
  })
  expect(shown.changed()).toBeGreaterThanOrEqual(2)
})

it("reports the eviction succeeded even if recreated under the same name, as with a StatefulSet", async () => {
  const shown = showPod(podOf("a", "web"))
  shown.world.evict = () => {
    shown.world.pods = [podOf("a", "web", { metadata: { uid: "uid-new" } })]
    return DONE
  }
  await shown.press("evict")
  await shown.confirm("evict")
  expect(shown.find("evict").result).toMatchObject({
    tone: "done",
    text: "Evicted a",
  })
})

it("keeps the Pod and shows the API server's reason as is when rejected", async () => {
  const shown = showPod(podOf("a", "web"), [budgetOf("web", 0)])
  await shown.press("evict")
  expect(shown.find("evict").question?.notes?.[0]).toContain(
    "The API server refuses until it allows one.",
  )
  await shown.confirm("evict")
  expect(shown.find("evict").result).toMatchObject({
    tone: "failed",
    text: "The cluster rejected the change",
    detail:
      "Cannot evict pod. The disruption budget web needs 2 healthy pods and has 2 currently",
  })
  expect(shown.api.evictPod).toHaveBeenCalledTimes(1)
})

it("writes in the question that two or more match and that it cannot be read; does not ask while editing", async () => {
  const twice = budgetOf("web", 1)
  const shown = showPod(podOf("a", "web"), [
    twice,
    { ...twice, metadata: { ...twice.metadata, name: "second" } },
  ])
  await shown.press("evict")
  expect(shown.find("evict").question?.notes?.[0]).toContain(
    "2 PodDisruptionBudgets cover this pod (web, second)",
  )
  shown.update({ editing: true })
  expect(shown.find("evict").question).toBeNull()
  expect(shown.find("evict").disabled).not.toBeNull()
  cleanup()
  const blind = showPod(podOf("a", "web"))
  blind.world.failing.PodDisruptionBudget = refusedRead(403, "forbidden")
  await blind.press("evict")
  expect(blind.find("evict").question?.notes?.[0]).toBe(
    "Could not read PodDisruptionBudgets: forbidden. The API server decides whether it can be evicted.",
  )
})
