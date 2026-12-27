import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { useUnusedView } from "@/adapter/in/hooks/useUnusedView"
import { REFERENCE_KINDS } from "@/domain/references"
import {
  POD_KIND,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

function setup(
  objects: Record<string, [name: string, type: string, object: object][]>,
  given: Partial<ListViewContext> = {},
  refused: string[] = [],
) {
  const calls: { kind: string; fields: readonly string[] }[] = []
  const api = {
    readObjects: async (
      _: string,
      { kind }: ResourceKind,
      { fields }: { fields: readonly string[] },
    ) => {
      calls.push({ kind, fields })
      if (refused.includes(kind))
        return {
          kind: "refused",
          code: 403,
          error: `${kind} is forbidden`,
          retryable: false,
        }
      const table = {
        columns: ["Name", "Type"],
        rows: (objects[kind] ?? []).map(([name, type, object]) => ({
          key: name,
          name,
          namespace: "shop",
          cells: [name, type],
          object: { kind, metadata: { name, uid: name }, ...object },
        })),
        truncated: false,
      } as unknown as ResourceTable
      return { kind: "read", readAt: 1, table }
    },
  } as unknown as ClusterApi
  const context: ListViewContext = {
    api,
    connectionId: "c1",
    kind: REFERENCE_KINDS.Secret,
    kinds: [],
    kindList: { unread: false, error: "", failed: [] },
    table: null,
    namespace: "shop",
    scope: ["shop"],
    filter: (table) => table,
    live: true,
    reconnects: 0,
    isShown: () => true,
    openDetail: () => {},
    brief: (reason) => reason,
    ...given,
  }
  const { result } = renderHook(() => useUnusedView(context))
  return { result, calls }
}

const SECRETS: [string, string, object][] = [
  ["used", "Opaque", {}],
  ["free", "Opaque", {}],
  ["sh.helm.release.v1.a.v1", "helm.sh/release.v1", {}],
]
const DEPLOYMENTS: [string, string, object][] = [
  [
    "web",
    "",
    {
      apiVersion: "apps/v1",
      spec: {
        template: {
          spec: {
            containers: [
              { name: "app", envFrom: [{ secretRef: { name: "used" } }] },
            ],
          },
        },
      },
    },
  ],
]

it("requests only metadata for the Secret list, and reads referrers once per kind and splits them", async () => {
  const { result, calls } = setup({ Secret: SECRETS, Deployment: DEPLOYMENTS })
  await waitFor(() => expect(result.current?.groups).not.toBeNull())
  expect(
    result.current?.groups?.map(({ use, items }) => [
      use,
      ...items.map(({ name }) => name),
    ]),
  ).toEqual([
    ["none", "free"],
    ["revisions"],
    ["managed", "sh.helm.release.v1.a.v1"],
    ["used", "used"],
  ])
  expect(result.current?.partial).toBe(false)
  // Do not request bodies that hold values.
  const own = calls.filter(({ kind }) => kind === "Secret")
  expect(own).toHaveLength(1)
  expect(own[0].fields.every((field) => field.startsWith("metadata/"))).toBe(
    true,
  )
  expect(calls).toHaveLength(12)
  expect(new Set(calls.map(({ kind }) => kind)).size).toBe(12)
  // Nor values written directly into environment variables.
  expect(
    calls
      .flatMap(({ fields }) => fields)
      .filter((f) => /\/env(\/value)?$/.test(f)),
  ).toEqual([])
})

it("does not claim there are none when some kinds are unreadable, and lists those kinds with reasons", async () => {
  const { result } = setup({ Secret: SECRETS }, {}, ["Deployment"])
  await waitFor(() => expect(result.current?.groups).not.toBeNull())
  expect(result.current?.partial).toBe(true)
  expect(result.current?.notes).toContain(
    "Not checked: Deployments (forbidden)",
  )
  expect(result.current?.notes).toContain("Deployment is forbidden")
})

it("is not selectable and does not read unless narrowed to one namespace, and is not shown for other kinds", async () => {
  const wide = setup({}, { namespace: null })
  const other = setup({}, { kind: POD_KIND })
  const closed = setup({}, { isShown: () => false })
  await act(async () => {})
  expect(wide.result.current?.disabled).toBe(
    "Narrow the list to one namespace first",
  )
  expect(other.result.current).toBeNull()
  expect([wide.calls, other.calls, closed.calls]).toEqual([[], [], []])
})
