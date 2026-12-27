import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useChangeQueue } from "@/adapter/in/hooks/useChangeQueue"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import { useRestartUsersWork } from "@/adapter/in/hooks/useRestartUsersWork"
import type {
  RestartCandidate,
  UsedBySection,
} from "@/adapter/in/hooks/useUsedBy"
import type { ObjectChange } from "@/domain/change"
import { REFERENCE_KINDS, TEMPLATE_KINDS } from "@/domain/references"
import type { ResourceKind, ResourceRef } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

const kindNamed = (name: string) =>
  TEMPLATE_KINDS.find(({ kind }) => kind === name) as ResourceKind
const workload = (
  name: string,
  spec: object = {},
  { uid = name, status = {} }: { uid?: string; status?: object } = {},
) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name, uid, generation: 2 },
  spec: { replicas: 2, ...spec },
  status: {
    observedGeneration: 2,
    replicas: 2,
    updatedReplicas: 2,
    readyReplicas: 2,
    availableReplicas: 2,
    ...status,
  },
})

function setup(
  objects: Record<string, unknown>,
  stale: string[] = [],
  readOnly = false,
) {
  const changes: { name: string; change: ObjectChange }[] = []
  const api = {
    readObject: async (_: string, { name }: ResourceRef) =>
      objects[name]
        ? { kind: "read", readAt: 1, object: objects[name] }
        : { kind: "refused", code: 404, error: "gone", retryable: false },
    changeObject: async (
      _: string,
      { name }: ResourceRef,
      change: ObjectChange,
    ) => {
      changes.push({ name, change })
      return { kind: "done", object: null, warnings: [] }
    },
  } as unknown as ClusterApi
  const refresh = vi.fn()
  const closeWork = vi.fn()
  const usedBy = {
    restartable: Object.keys(objects).map(
      (name): RestartCandidate => ({
        kind: kindNamed("Deployment"),
        name,
        uid: name,
        stale: stale.includes(name),
      }),
    ),
    refresh,
  } as unknown as UsedBySection
  const { result, rerender } = renderHook(
    ({ reconnects }) => {
      const changeQueue = useChangeQueue(false)
      const work = useRestartUsersWork(
        {
          api,
          connectionId: "c1",
          connectionName: "dev",
          target: {
            kind: REFERENCE_KINDS.ConfigMap,
            namespace: "shop",
            name: "conf",
          },
          active: true,
          reconnects,
          readOnly,
          usedBy,
          changeQueue,
          brief: (reason: string) => reason,
          closeWork,
          onSent: () => {},
        } as unknown as DetailWorkContext,
        true,
      )
      return { work, changeQueue }
    },
    { initialProps: { reconnects: 0 } },
  )
  return { result, rerender, changes, refresh, closeWork, objects }
}
const rowsOf = async (result: ReturnType<typeof setup>["result"]) => {
  await waitFor(() => expect(result.current.work?.rows).not.toBeNull())
  return result.current.work?.rows ?? []
}

it("preselects only those likely running on old values, and disables with a reason those that will not be replaced and those that were recreated", async () => {
  const { result } = setup(
    {
      web: workload("web"),
      api: workload("api", { strategy: { type: "Recreate" } }),
      held: workload("held", { paused: true }),
      again: workload("again", {}, { uid: "other" }),
      gone: null,
    },
    ["web"],
  )
  const rows = await rowsOf(result)
  expect(
    rows.map(({ name, pods, strategy, blocked }) => [
      name,
      pods,
      strategy,
      blocked,
    ]),
  ).toEqual([
    ["web", 2, "RollingUpdate", null],
    ["api", 2, "Recreate", null],
    [
      "held",
      2,
      "RollingUpdate",
      "This deployment is paused. Resume it before restarting.",
    ],
    ["again", 2, "RollingUpdate", "It was deleted and created again."],
    ["gone", null, "", "It no longer exists."],
  ])
  expect([...(result.current.work?.picked ?? [])]).toEqual(["web"])
  expect(rows[0].notes.length).toBeGreaterThan(0)
  expect(result.current.work?.questionOf(rows.slice(0, 1))).toBe(
    "Restart deployment web in namespace shop on dev?",
  )
  expect(result.current.work?.questionOf(rows.slice(0, 2))).toBe(
    "Restart 2 workloads in namespace shop on dev?",
  )
})

it("re-reads everything, including what could not be read, after a reconnect", async () => {
  const { result, rerender, objects } = setup({ web: null })
  expect((await rowsOf(result))[0].blocked).toBe("It no longer exists.")
  objects.web = workload("web")
  rerender({ reconnects: 1 })
  await waitFor(() => expect(result.current.work?.rows?.[0].blocked).toBeNull())
})

it("restarts one by one with the same group marker, and re-reads the consumers after all finish", async () => {
  const { result, changes, refresh, closeWork } = setup({
    web: workload("web"),
    api: workload("api"),
  })
  const rows = await rowsOf(result)
  await act(async () => result.current.work?.onConfirm(rows))
  await waitFor(() => expect(result.current.changeQueue.remaining).toBe(0))
  expect(changes.map(({ name }) => name)).toEqual(["web", "api"])
  const batches = changes.map(({ change }) => change.batch)
  expect(batches[0]).toEqual(batches[1])
  expect(batches[0]?.label).toBe("Restart 2 workloads")
  expect(closeWork).toHaveBeenCalledTimes(1)
  expect(refresh).toHaveBeenCalledTimes(1)
  // Rows in the pane also show per-target results.
  const { tone, text, detail, onDismiss } = result.current.work?.result ?? {}
  expect([tone, text]).toEqual(["done", "Restarted 2 workloads"])
  expect(detail).toMatch(/^Deployment web: Restarted\..*\nDeployment api: /)
  act(() => onDismiss?.())
  expect(result.current.work?.result).toBeNull()
})

it("fails and sends no more if recreated as a different object while watching through", async () => {
  const { result, changes, objects } = setup({
    web: workload("web"),
    api: workload("api"),
  })
  const rows = await rowsOf(result)
  objects.web = workload("web", {}, { uid: "other" })
  await act(async () => result.current.work?.onConfirm(rows))
  await waitFor(() => expect(result.current.changeQueue.remaining).toBe(0))
  expect(
    result.current.changeQueue.items.map(({ state, line }) => [
      state,
      line?.text,
    ]),
  ).toEqual([
    ["failed", "It was deleted and created again."],
    ["notSent", undefined],
  ])
  expect(result.current.work?.result).toMatchObject({
    tone: "failed",
    text: "Restarted 0 of 2 workloads: 1 failed, 1 not sent",
  })
  expect(changes).toHaveLength(1)
})

it("does not count or mark as done the one whose watch was stopped midway", async () => {
  const { result } = setup({
    web: workload("web", {}, { status: { updatedReplicas: 1 } }),
  })
  const rows = await rowsOf(result)
  await act(async () => result.current.work?.onConfirm(rows))
  await waitFor(() =>
    expect(result.current.changeQueue.items[0].state).toBe("following"),
  )
  expect(result.current.work?.result).toMatchObject({
    tone: "progress",
    text: "Restarting 1 workload: 0 done",
  })
  act(() => result.current.changeQueue.stop())
  expect(result.current.work?.result).toMatchObject({
    tone: "note",
    text: "Restarted 0 of 1 workload: 1 sent but not checked to the end",
  })
})
