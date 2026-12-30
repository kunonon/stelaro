import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useNewestPod } from "@/adapter/in/hooks/useNewestPod"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import { fakeRevision } from "@/domain/tests/fake-revision"
import type { WorkloadPod } from "@/domain/workload-pods"

afterEach(cleanup)

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

function setup(created: string, revisionCreated: string) {
  const readObjects = vi.fn(
    async (
      _: string,
      __: object,
      { fieldSelector }: { fieldSelector: string },
    ) => ({
      kind: "read" as const,
      readAt: 1,
      table: {
        columns: [],
        truncated: false,
        rows: fieldSelector.includes("Preempted")
          ? [
              {
                object: {
                  reason: "Preempted",
                  message: "",
                  involvedObject: { name: "web-abc-zzzzz" },
                  lastTimestamp: created,
                },
              },
            ]
          : [],
      },
    }),
  )
  const object = {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { uid: "u1", name: "web", generation: 1 },
    spec: { replicas: 1 },
    status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1 },
  }
  const pod = {
    row: {
      key: "p1",
      name: "web-abc-11111",
      namespace: "shop",
      cells: [],
      object: { metadata: { creationTimestamp: created } },
    },
    revision: "rs-1",
    isNew: true,
  } as unknown as WorkloadPod
  const workload = (read = true, error = "") =>
    ({
      history: {
        read,
        error,
        members: { pods: [pod], others: 0, unknown: 0, truncated: false },
        owned: read
          ? [
              fakeRevision("rs-1", 1, {
                name: "web-abc",
                created: revisionCreated,
              }),
            ]
          : [],
      },
    }) as unknown as WorkloadSections
  const context = (more: Partial<DetailContext> = {}) =>
    ({
      api: { readObjects },
      connectionId: "c1",
      target: { namespace: "shop" },
      object,
      live: true,
      reconnects: 0,
      isOpen: () => true,
      brief: (reason: string) => reason,
      ...more,
    }) as unknown as DetailContext
  return { readObjects, workload, context }
}
type Props = [DetailContext, WorkloadSections | null]
const run = (...props: Props) =>
  renderHook(([context, workload]: Props) => useNewestPod(context, workload), {
    initialProps: props,
  })

it("reads no events when the object and revisions alone decide it", async () => {
  const { readObjects, workload, context } = setup(ago(60_000), ago(61_000))
  const { result } = run(context(), workload())
  await act(async () => {})
  expect(result.current?.reason).toBe("Created with the first revision")
  expect(readObjects).not.toHaveBeenCalled()
})

it("reads the remaining events only once, with 4 requests, when it cannot be decided", async () => {
  const { readObjects, workload, context } = setup(ago(60_000), ago(3_600_000))
  const { result, rerender } = run(context(), workload())
  await act(async () => {})
  expect(result.current?.reason).toBe("Pod web-abc-zzzzz was preempted")
  rerender([context(), workload()])
  await act(async () => {})
  expect(readObjects).toHaveBeenCalledTimes(4)
})

it("does not read while Overview is not shown, while the section is closed, or while waiting for the list of revisions", async () => {
  const { readObjects, workload, context } = setup(ago(60_000), ago(3_600_000))
  const { result, rerender } = run(context({ live: false }), workload())
  await act(async () => {})
  expect(result.current?.reason).toBe("Checking events…")
  rerender([context({ isOpen: () => false }), workload()])
  await act(async () => {})
  rerender([context(), workload(false)])
  await act(async () => {})
  expect(result.current).toBeNull()
  expect(readObjects).not.toHaveBeenCalled()
})

it("asserts neither the Pod nor the reason and reads no events when the list of revisions cannot be read", async () => {
  const { readObjects, workload, context } = setup(ago(60_000), ago(3_600_000))
  const { result } = run(context(), workload(false, "forbidden"))
  await act(async () => {})
  expect(result.current).toMatchObject({
    pod: null,
    reason: "Can't tell which pods belong to this Deployment",
    basis: ["Could not read revisions: forbidden"],
  })
  expect(readObjects).not.toHaveBeenCalled()
})

it("does not write that there are none, and shows the reason, when events cannot be read", async () => {
  const { readObjects, workload, context } = setup(ago(60_000), ago(3_600_000))
  readObjects.mockResolvedValue({
    kind: "refused",
    code: 403,
    error: "events is forbidden",
    retryable: false,
  } as never)
  const { result } = run(context(), workload())
  await act(async () => {})
  expect(result.current).toMatchObject({
    reason: "The reason can't be determined",
    basis: ["Could not read events: events is forbidden"],
  })
})
