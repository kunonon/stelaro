import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { accessMemory } from "@/adapter/in/hooks/access-memory"
import type { BulkContext } from "@/adapter/in/hooks/useBulkChange"
import { useCleanUp } from "@/adapter/in/hooks/useCleanUp"
import type { QueuedChange } from "@/domain/change"
import { FINISHED_PODS } from "@/domain/finished-pods"
import type { ResourceKind } from "@/domain/resource"

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-12-23T12:00:00"))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const OLD = "2026-12-01T00:00:00Z"
const pod = (name: string, namespace: string, job = false) => ({
  metadata: {
    uid: `uid-${name}`,
    name,
    namespace,
    ownerReferences: job
      ? [
          {
            apiVersion: "batch/v1",
            kind: "Job",
            name: "load",
            uid: "uid-load",
            controller: true,
          },
        ]
      : [],
  },
  status: {
    phase: "Failed",
    containerStatuses: [
      { state: { terminated: { reason: "Error", finishedAt: OLD } } },
    ],
  },
})
const REFUSED = {
  kind: "refused",
  code: 403,
  error: "jobs is forbidden",
  retryable: false,
}

async function show(
  pods: object[],
  scope: string[] = [],
  refusedIn: string[] = [],
) {
  const readObjects = vi.fn(
    async (
      _: string,
      kind: ResourceKind,
      { namespace }: { namespace?: string; fieldSelector?: string },
    ) =>
      kind.kind === "Job" || refusedIn.includes(namespace ?? "")
        ? REFUSED
        : {
            kind: "read",
            readAt: 1,
            table: {
              columns: [],
              truncated: false,
              rows: pods
                .filter(
                  (pod) =>
                    !namespace ||
                    (pod as { metadata: { namespace: string } }).metadata
                      .namespace === namespace,
                )
                .map((object, at) => ({ key: String(at), object })),
            },
          },
  )
  const start = vi.fn((_: QueuedChange[], __: object) => true)
  const context = {
    api: {
      readObjects,
      deleteObject: vi.fn(),
      ownRules: async () => ({
        kind: "read",
        readAt: 1,
        rules: [],
        incomplete: true,
      }),
    },
    connectionId: "c1",
    connectionName: "dev",
    refusals: new Map(),
    reconnects: 0,
    active: true,
    brief: (reason: string) => reason,
    access: {
      kind: "writable",
      scope: { kind: "namespace", name: "shop" },
      until: null,
    },
    ownAccess: accessMemory(),
    queue: { remaining: 0, start },
  } as unknown as BulkContext
  const { result } = renderHook(() => useCleanUp(context, scope))
  await act(async () => {})
  return { cleanUp: () => result.current, start, readObjects }
}

it("asks the API server only for finished Pods and does not send Pods outside the writable scope", async () => {
  const { cleanUp, start, readObjects } = await show([
    pod("a", "shop"),
    pod("b", "store"),
  ])
  expect(readObjects.mock.calls[0][2].fieldSelector).toBe(FINISHED_PODS)
  // Without Job Pods, Jobs are not read
  expect(readObjects).toHaveBeenCalledTimes(1)
  // The count includes only what is sent
  expect(cleanUp().count).toBe(1)
  expect(cleanUp().question).toBe("Clean up 1 finished pod on dev?")
  expect(cleanUp().manyNamespaces).toBe(true)
  expect(cleanUp().groups?.map(({ namespace }) => namespace)).toEqual([
    "shop",
    "store",
  ])
  expect(cleanUp().problems).toEqual([
    "1 pod will not be sent. Writable only in shop. This resource is in store.",
  ])
  expect(cleanUp().onStart()).toBe(true)
  const [queue, options] = start.mock.calls[0]
  expect(queue.map(({ skip }) => skip !== undefined)).toEqual([false, true])
  expect(options).toEqual({
    stopOnFailure: false,
    label: "Clean up 2 finished pods",
  })
})

it("when Jobs are unreadable, their Pods are not preselected and can be deleted if selected", async () => {
  const { cleanUp, start } = await show([pod("a", "shop", true)], ["shop"])
  const [group] = cleanUp().groups ?? []
  expect(group.held).toBe("Could not check whether the job has finished")
  expect(cleanUp().gaps).toEqual(["Could not read the jobs: jobs is forbidden"])
  expect(cleanUp().blocked).toBe("Select pods first")
  expect(cleanUp().onStart()).toBe(false)
  expect(start).not.toHaveBeenCalled()
  act(() => cleanUp().onToggle(group.key))
  expect(cleanUp().blocked).toBeNull()
  expect(cleanUp().onStart()).toBe(true)
})

it("when some namespaces are unreadable, returns the reason even without finished Pods", async () => {
  const { cleanUp } = await show([], ["shop", "store"], ["store"])
  expect(cleanUp().groups).toEqual([])
  expect(cleanUp().gaps).toEqual([
    "Could not read the pods in store: jobs is forbidden",
  ])
})
