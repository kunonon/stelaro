import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useFluxChain } from "@/adapter/in/hooks/useFluxChain"
import { FLUX_SOURCE_GROUP } from "@/domain/flux-chain"
import { FLUX_HELM_RELEASE, FLUX_KUSTOMIZATION } from "@/domain/managed-by"
import { RESOURCE_KINDS } from "@/domain/resource"

afterEach(cleanup)

const kindOf = ({ group, kind }: { group: string; kind: string }) => ({
  group,
  // Uses the CRD version found in the cluster's list of kinds.
  version: "v7",
  kind,
  plural: `${kind.toLowerCase()}s`,
  namespaced: true,
  label: kind,
})
const FLUX_KINDS = [
  FLUX_KUSTOMIZATION,
  FLUX_HELM_RELEASE,
  { group: FLUX_SOURCE_GROUP, kind: "GitRepository" },
].map(kindOf)

const made = (spec: object, status: string, reason = "", transition = "1") => ({
  metadata: { generation: 1 },
  spec,
  status: {
    observedGeneration: status === "True" ? 1 : -1,
    conditions: [
      { type: "Ready", status, reason, lastTransitionTime: transition },
    ],
  },
})
const after = (...names: string[]) => ({
  dependsOn: names.map((name) => ({ name })),
})

function setup(
  object: unknown,
  others: Record<string, unknown>,
  change: object = {},
) {
  const openTool = vi.fn()
  const readObject = vi.fn(
    async (
      _: string,
      target: { kind: { kind: string; version: string }; name: string },
    ) => {
      const found = others[target.name]
      return found
        ? { kind: "read", readAt: 1, object: found }
        : { kind: "refused", code: 404, error: "gone", retryable: false }
    },
  )
  const base = {
    api: { readObject },
    connectionId: "c1",
    target: { kind: FLUX_KINDS[0], namespace: "flux", name: "root" },
    kinds: [...RESOURCE_KINDS, ...FLUX_KINDS],
    kindList: { unread: false, error: "", failed: [] },
    object,
    live: true,
    reconnects: 0,
    refusals: new Map(),
    isOpen: () => true,
    brief: (reason: string) => reason,
    openTool,
    ...change,
  }
  const view = renderHook(
    (change: object) =>
      useFluxChain({ ...base, ...change } as unknown as DetailContext),
    { initialProps: {} },
  )
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  return {
    openTool,
    readObject,
    names: () => readObject.mock.calls.map(([, { name }]) => name),
    value: () => view.result.current,
    settle,
    rerender: async (change: object) => {
      view.rerender(change)
      await settle()
    },
  }
}

it("follows only the upstream of objects that are not healthy, and reads the same object only once", async () => {
  const view = setup(
    made(after("a", "b", "ok"), "False", "DependencyNotReady"),
    {
      a: made(after("c"), "False", "DependencyNotReady"),
      b: made(after("c", "root"), "False", "DependencyNotReady"),
      c: made({}, "False", "BuildFailed"),
      ok: made(after("never"), "True"),
    },
  )
  await view.settle()
  expect(view.names()).toEqual(["a", "b", "ok", "c"])
  expect(view.readObject.mock.calls[0][1].kind.version).toBe("v7")
  expect(view.value()?.chain?.children.map(({ state }) => state)).toEqual([
    "waiting",
    "waiting",
    "ready",
  ])
  expect(view.value()?.release).toBeNull()
})

it("also follows a dependency that appeared first through readyExpr if a plain waiting branch has it", async () => {
  const view = setup(
    made(
      { dependsOn: [{ name: "a", readyExpr: "true" }, { name: "b" }] },
      "False",
      "DependencyNotReady",
    ),
    {
      a: made(after("c"), "False", "DependencyNotReady"),
      b: made(after("a"), "False", "DependencyNotReady"),
      c: made({}, "False", "BuildFailed"),
    },
  )
  await view.settle()
  expect(view.names()).toEqual(["a", "b", "c"])
})

it("stops at 40", async () => {
  const names = Array.from({ length: 50 }, (_, at) => `d${at}`)
  const view = setup(made(after(...names), "False", "DependencyNotReady"), {})
  await view.settle()
  expect(view.names()).toHaveLength(40)
  expect(view.value()?.chain?.children[39].state).toBe("missing")
  expect(view.value()?.chain?.children[40].note).toContain("first 40")
})

it("re-reads when the opened resource changes status or Refresh is clicked, and clears the mark once the dependency is fixed", async () => {
  const others: Record<string, unknown> = {
    a: made({}, "False", "BuildFailed"),
  }
  const root = made(after("a"), "False", "DependencyNotReady")
  const view = setup(root, others)
  await view.settle()
  expect(view.value()?.chain?.children[0].blocked).toBe(true)
  await view.rerender({ object: { ...root } })
  expect(view.names()).toHaveLength(1)
  others.a = made({}, "True")
  act(() => view.value()?.refresh())
  await view.settle()
  expect(view.names()).toHaveLength(2)
  expect(view.value()?.chain?.children[0].blocked).toBe(false)
  await view.rerender({
    object: made(after("a"), "False", "DependencyNotReady", "2"),
  })
  expect(view.names()).toHaveLength(3)
})

it("does not read while the section is closed or hidden, or for other kinds", async () => {
  const root = made(after("a"), "False", "DependencyNotReady")
  for (const change of [{ isOpen: () => false }, { live: false }]) {
    const view = setup(root, {}, change)
    await view.settle()
    expect(view.names()).toEqual([])
  }
  const other = setup(
    root,
    {},
    { target: { kind: RESOURCE_KINDS[0], namespace: "flux", name: "root" } },
  )
  await other.settle()
  expect(other.value()).toBeNull()
})

it("does not read a kind that is not in the cluster, and reports it as undeterminable", async () => {
  const view = setup(
    made(
      { sourceRef: { kind: "Bucket", name: "b" } },
      "False",
      "ArtifactFailed",
    ),
    {},
  )
  await view.settle()
  expect(view.names()).toEqual([])
  expect(view.value()?.chain?.children[0]).toMatchObject({
    state: "unknown",
    note: "Could not read it: the cluster does not list the kind Bucket",
  })
})

it("can open the release with the matching name from a HelmRelease", async () => {
  const target = { kind: FLUX_KINDS[1], namespace: "flux", name: "web" }
  const object = (spec: object) => ({
    ...made(spec, "True"),
    metadata: { name: "web", namespace: "flux", generation: 1 },
  })
  const view = setup(object({ targetNamespace: "shop" }), {}, { target })
  await view.settle()
  const release = view.value()?.release
  if (!release || !("open" in release)) throw new Error("cannot open it")
  release.open()
  expect(view.openTool).toHaveBeenCalledWith({
    kind: "helm-release",
    namespace: "flux",
    name: "shop-web",
  })
  const remote = setup(object({ kubeConfig: {} }), {}, { target })
  await remote.settle()
  expect(remote.value()?.release).toHaveProperty("reason")
})
