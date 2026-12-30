import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { claimColumns } from "@/adapter/in/components/claim-columns"
import { useClaimColumns } from "@/adapter/in/hooks/useClaimColumns"
import type { ListColumnContext } from "@/adapter/in/hooks/useListColumns"
import {
  PERSISTENT_VOLUME_CLAIM_KIND,
  POD_KIND,
  type ResourceKind,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const row = (name: string, object: unknown = {}): ResourceRow => ({
  key: name,
  name,
  namespace: "shop",
  cells: [name],
  object,
})
const table = (rows: ResourceRow[], truncated = false): ResourceTable =>
  ({ columns: ["Name"], rows, truncated }) as ResourceTable
const pod = (name: string, claimName: string) =>
  row(name, {
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name, uid: name },
    spec: {
      containers: [{ name: "app" }],
      volumes: [{ name: "data", persistentVolumeClaim: { claimName } }],
    },
  })
const UNUSED = {
  status: {
    conditions: [
      {
        type: "Unused",
        status: "True",
        lastTransitionTime: "2026-01-02T12:00:00Z",
      },
    ],
  },
}
const CLAIMS = table([row("used"), row("idle", UNUSED)])

function setup(
  answer: (kind: ResourceKind) => ResourceTable | string,
  given: Partial<ListColumnContext> = {},
) {
  const calls: string[] = []
  const api = {
    readObjects: async (_: string, kind: ResourceKind) => {
      calls.push(kind.kind)
      const found = answer(kind)
      return typeof found === "string"
        ? { kind: "refused", code: 403, error: found, retryable: false }
        : { kind: "read", readAt: 1, table: found }
    },
  } as unknown as ClusterApi
  const context: ListColumnContext = {
    api,
    connectionId: "c1",
    kind: PERSISTENT_VOLUME_CLAIM_KIND,
    table: CLAIMS,
    scope: ["shop"],
    saved: undefined,
    live: true,
    reloads: 0,
    now: Date.UTC(2026, 0, 10, 12),
    readAt: 0,
    brief: (reason) => reason,
    ...given,
  }
  const { result } = renderHook(() => useClaimColumns(context))
  const texts = () => {
    const [column] = result.current ? claimColumns(result.current) : []
    return CLAIMS.rows.map((row) => column.text(row))
  }
  return { calls, result, texts }
}

it("shows the using Pods or since when unused, without claiming none until read", async () => {
  const { calls, texts } = setup(({ kind }) =>
    table(kind === "Pod" ? ["a", "b", "c"].map((n) => pod(n, "used")) : []),
  )
  expect(texts()).toEqual(["…", "…"])
  await waitFor(() => expect(texts()[0]).toBe("a, b and 1 more"))
  expect(texts()[1]).toMatch(
    /^No Pods, unused since .*Jan 2|^No Pods, unused since /,
  )
  expect([...calls].sort()).toEqual([
    "CronJob",
    "DaemonSet",
    "Deployment",
    "Job",
    "Pod",
    "StatefulSet",
  ])
})

it("when Pods are unreadable or cut off at the limit, shows Unknown and reports the reason", async () => {
  const refused = setup((kind) =>
    kind === POD_KIND ? "pods is forbidden" : table([]),
  )
  await waitFor(() => expect(refused.texts()).toEqual(["Unknown", "Unknown"]))
  expect(refused.result.current?.notes).toEqual([
    "Could not read pods: pods is forbidden",
  ])

  const capped = setup((kind) =>
    kind === POD_KIND ? table([pod("a", "used")], true) : table([]),
  )
  await waitFor(() => expect(capped.texts()).toEqual(["a", "Unknown"]))
})

it("even if workloads are unreadable, shows the Pod part", async () => {
  const { result, texts } = setup(({ kind }) =>
    kind === "CronJob"
      ? "cronjobs is forbidden"
      : table(kind === "Pod" ? [pod("a", "used")] : []),
  )
  await waitFor(() => expect(texts()[0]).toBe("a"))
  await waitFor(() => expect(result.current?.notes).toHaveLength(1))
  expect(result.current?.notes[0]).toContain("cronjobs is forbidden")
})

it("does not read when the column is hidden, off screen or for other kinds", async () => {
  const answer = () => table([])
  const hidden = setup(answer, { saved: ["Name"] })
  const away = setup(answer, { live: false })
  const pods = setup(answer, { kind: POD_KIND })
  await act(async () => {})
  expect([hidden.calls, away.calls, pods.calls]).toEqual([[], [], []])
  expect(pods.result.current).toBeNull()
})
