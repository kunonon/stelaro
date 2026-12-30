import { cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { useRequestsView } from "@/adapter/in/hooks/useRequestsView"
import {
  POD_KIND,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

const DEPLOYMENT: ResourceKind = {
  ...POD_KIND,
  group: "apps",
  plural: "deployments",
  kind: "Deployment",
}
const EMPTY: ResourceTable = { columns: ["Name"], rows: [], truncated: false }
const context = (
  answer: (kind: string, namespace?: string) => object,
  scope: string[],
) =>
  ({
    api: {
      listApiResources: async () => [],
      readObjects: async (
        _id: string,
        { kind }: ResourceKind,
        { namespace }: { namespace?: string },
      ) => answer(kind, namespace),
    } as unknown as ClusterApi,
    connectionId: "c1",
    kind: DEPLOYMENT,
    kinds: [],
    scope,
    table: {
      ...EMPTY,
      rows: scope.map((namespace) => ({
        key: `uid-${namespace}`,
        name: "web",
        namespace,
        cells: ["web"],
        object: {},
      })),
    },
    live: true,
    reconnects: 0,
    isShown: () => true,
    openDetail: () => {},
    brief: (reason: string) => reason,
  }) as unknown as ListViewContext

it("does not count unfound Pods as 0 when ReplicaSets are cut off at the limit, and writes that it is partial", async () => {
  const given = context(
    (kind) => ({
      kind: "read",
      readAt: kind === "ReplicaSet" ? 5 : 9,
      table: { ...EMPTY, truncated: kind === "ReplicaSet" },
    }),
    ["a"],
  )
  const { result } = renderHook(() => useRequestsView(given))
  await waitFor(() => expect(result.current?.rows).toHaveLength(1))
  expect(result.current?.rows?.[0].pods).toBeNull()
  expect(result.current?.readAt).toBe(5)
  expect(result.current?.notes.join(" ")).toMatch(
    /5,000 ReplicaSets .*These are partial totals\./,
  )
})

it("does not count namespaces whose Pods cannot be read, and writes the reason", async () => {
  const given = context(
    (_, namespace) =>
      namespace === "b"
        ? { kind: "refused", code: 403, error: "forbidden", retryable: false }
        : { kind: "read", readAt: 1, table: EMPTY },
    ["a", "b"],
  )
  const { result } = renderHook(() => useRequestsView(given))
  await waitFor(() => expect(result.current?.rows).toHaveLength(2))
  const pods = result.current?.rows?.map((row) => [
    row.workload.namespace,
    row.pods,
  ])
  expect(pods).toEqual(
    expect.arrayContaining([
      ["a", 0],
      ["b", null],
    ]),
  )
  expect(result.current?.notes.join(" ")).toContain("Pods are not counted in b")
})
