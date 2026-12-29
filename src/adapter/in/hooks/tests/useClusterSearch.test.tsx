import { act, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import { expect, it, vi } from "vitest"
import type { TabKinds } from "@/adapter/in/hooks/place"
import { useClusterSearch } from "@/adapter/in/hooks/useClusterSearch"
import {
  type ConnectedCluster,
  ConnectedTabsContext,
} from "@/adapter/in/hooks/useConnectedTabs"
import { RefusedError } from "@/domain/refused"
import {
  APPLICATION_KIND,
  NODE_KIND,
  POD_KIND,
  type ResourceKind,
  type ResourceTable,
  SERVICE_KIND,
} from "@/domain/resource"
import { READ_ONLY } from "@/domain/write-access"

const KINDS = [POD_KIND, SERVICE_KIND, NODE_KIND]
const READ = { unread: false, error: "", failed: [] }
const ALL_READ: TabKinds = { kinds: KINDS, kindList: READ, note: null }

const tab = (id: string, signIn = false): ConnectedCluster => ({
  id,
  name: id,
  access: READ_ONLY,
  connectionId: `c-${id}`,
  signIn,
})
const tableOf = (kind: ResourceKind, truncated = false): ResourceTable => ({
  columns: ["Name"],
  truncated,
  rows: [`${kind.plural}-1`, "other"].map((name) => ({
    key: name,
    name,
    namespace: kind.namespaced ? "shop" : null,
    cells: [name],
  })),
})

type List = (
  connectionId: string,
  kind: ResourceKind,
  namespace: string | undefined,
) => ResourceTable | Promise<ResourceTable>

function setup(
  {
    text = "kind=Pod pods-1 ",
    kind = POD_KIND as ResourceKind | string | null,
  } = {},
  {
    list = ((_, kind) => tableOf(kind)) as List,
    // A missing namespace is 404; if the value is a function, its result
    namespace = (_name: string, _connectionId: string): number | null => 200,
    tabs = [tab("dev"), tab("staging")],
    kindsOf = (_: string): TabKinds | null => ALL_READ,
    unconnected = [] as { id: string; name: string }[],
  } = {},
) {
  const listResources = vi.fn(
    async (
      connectionId: string,
      kind: ResourceKind,
      _field?: string,
      _label?: string,
      namespace?: string,
    ) => list(connectionId, kind, namespace),
  )
  const readObject = vi.fn(
    async (connectionId: string, { name }: { name: string }) => {
      const code = namespace(name, connectionId)
      return code === 200
        ? { kind: "read" as const, readAt: 1, object: {} }
        : {
            kind: "refused" as const,
            code,
            error: `refused ${code}`,
            retryable: false,
          }
    },
  )
  const shown = { tabs }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ConnectedTabsContext value={shown.tabs}>{children}</ConnectedTabsContext>
  )
  const view = renderHook(
    () =>
      useClusterSearch(
        { listResources, readObject },
        { text, kind, kindsOf, unconnected },
      ),
    { wrapper },
  )
  return {
    ...view,
    listResources,
    readObject,
    shown,
    settle: () => act(async () => {}),
    result: (id: string) => {
      const found = view.result.current.results?.find(
        (entry) => entry.id === id,
      )
      if (!found) throw new Error(`no result for ${id}`)
      return found
    },
    search: () => view.result.current,
  }
}
const names = (result: { groups: { table: ResourceTable }[] }) =>
  result.groups.flatMap(({ table }) => table.rows.map(({ name }) => name))

it("a search with a fixed kind runs once on all connected tabs as soon as it is opened", async () => {
  const { settle, result, listResources, search } = setup()
  await settle()
  expect(listResources.mock.calls.map(([id, kind]) => [id, kind.kind])).toEqual(
    [
      ["c-dev", "Pod"],
      ["c-staging", "Pod"],
    ],
  )
  expect(result("dev").state).toBe("done")
  expect(names(result("staging"))).toEqual(["pods-1"])
  expect(search().reading).toBe(false)
  expect(search().readAt).not.toBeNull()
})

it("without a fixed kind, shows the request count and sends nothing until Search is pressed", async () => {
  const { settle, search, listResources, result } = setup({
    text: "pods-1",
    kind: null,
  })
  await settle()
  expect(search().results).toBeNull()
  expect(search().estimate).toEqual({ requests: 6, clusters: 2 })
  expect(listResources).not.toHaveBeenCalled()
  await act(async () => search().start())
  expect(listResources).toHaveBeenCalledTimes(6)
  expect(names(result("dev"))).toEqual(["pods-1"])
})

it("sends no list to a missing namespace and says so; if unverified with 0 results, adds that", async () => {
  const { settle, result, listResources, search } = setup(
    { text: "kind=Pod namespace=shop nothing ", kind: POD_KIND },
    {
      tabs: [tab("dev"), tab("staging"), tab("prod")],
      namespace: (_, id) =>
        id === "c-staging" ? 404 : id === "c-prod" ? 403 : 200,
    },
  )
  await settle()
  expect(result("staging")).toMatchObject({
    state: "blocked",
    reason: "There is no namespace shop in staging.",
  })
  expect(listResources.mock.calls.map(([id]) => id)).toEqual([
    "c-dev",
    "c-prod",
  ])
  expect(result("dev")).toMatchObject({ state: "done", namespaceNotes: [] })
  expect(result("prod").namespaceNotes).toEqual([
    "Could not check whether the namespace shop exists in prod: refused 403",
  ])

  // Removes only the namespace restriction and searches again
  listResources.mockClear()
  await act(async () => search().widen?.())
  expect(search().text).toBe("kind=Pod nothing ")
  expect(search().widen).toBeNull()
  expect(listResources.mock.calls.map(([, , , , name]) => name)).toEqual([
    undefined,
    undefined,
    undefined,
  ])
})

it("distinguishes not connected, sign-in required, 401, no such kind and 403 from not found", async () => {
  const { settle, result, listResources } = setup(undefined, {
    tabs: ["out", "expired", "old", "limited"].map((id) =>
      tab(id, id === "out"),
    ),
    unconnected: [{ id: "idle", name: "idle" }],
    kindsOf: (id) =>
      id === "c-old" ? { ...ALL_READ, kinds: [NODE_KIND] } : ALL_READ,
    list: (id, kind) => {
      if (id === "c-expired") throw new RefusedError(401, "Unauthorized")
      if (id === "c-limited") throw new RefusedError(403, "forbidden")
      return tableOf(kind)
    },
  })
  await settle()
  expect(result("idle").reason).toBe("Not connected. Connect this tab first.")
  expect(result("out").reason).toBe("Sign in and reconnect in the tab out.")
  expect(result("expired").reason).toBe(
    "Sign in and reconnect in the tab expired.",
  )
  expect(result("old").reason).toBe("old does not serve Pod.")
  // If no kind could be read, do not treat it as searched, and write only the reason
  expect(result("limited")).toMatchObject({
    state: "blocked",
    reason: "Could not search limited: forbidden",
    failed: [],
  })
  expect(listResources.mock.calls.map(([id]) => id)).toEqual([
    "c-expired",
    "c-limited",
  ])
})

it("does not claim a kind is missing on tabs whose kind list is unread", async () => {
  const lists: Record<string, TabKinds> = {
    "c-dev": {
      kinds: KINDS,
      kindList: { unread: true, error: "", failed: [] },
      note: "Still checking",
    },
    "c-staging": {
      kinds: KINDS,
      kindList: {
        ...READ,
        failed: [{ groupVersion: "argoproj.io/v1alpha1", reason: "503" }],
      },
      note: "These API groups were not searched",
    },
  }
  const { settle, result } = setup(
    { text: "kind=Application ", kind: APPLICATION_KIND },
    { kindsOf: (id) => lists[id] },
  )
  await settle()
  expect(result("dev").reason).toBe(
    "Still checking dev for kinds. Search again in a moment.",
  )
  expect(result("staging").reason).toBe(
    "Could not check staging for the kind Application: 503",
  )
})

it("keeps the kinds cut off at the limit and that not all kinds were searched", async () => {
  const { settle, search, result } = setup(
    { text: "nothing", kind: null },
    {
      list: (_, kind) => tableOf(kind, kind === POD_KIND),
      kindsOf: () => ({ ...ALL_READ, note: "Only the built-in kinds" }),
    },
  )
  await settle()
  await act(async () => search().start())
  expect(result("dev")).toMatchObject({
    truncated: [{ kind: "Pods" }],
    kindsNote: "Only the built-in kinds",
    groups: [],
  })
})

it("Stop sends no more and shows what was read so far, discarding results that arrive later", async () => {
  const waiting: (() => void)[] = []
  const many = Array.from({ length: 10 }, (_, at) => ({
    ...POD_KIND,
    plural: `kind${at}`,
    kind: `Kind${at}`,
    label: `Kind${at}`,
  }))
  const { settle, search, result, listResources } = setup(
    { text: "kind", kind: null },
    {
      tabs: [tab("dev")],
      kindsOf: () => ({ ...ALL_READ, kinds: many }),
      list: (_, kind) =>
        new Promise((resolve) => {
          waiting.push(() => resolve(tableOf(kind)))
        }),
    },
  )
  await settle()
  await act(async () => search().start())
  // At most 6 are sent to one cluster at once
  expect(listResources).toHaveBeenCalledTimes(6)
  await act(async () => waiting[0]())
  expect(result("dev")).toMatchObject({ state: "reading", done: 1, total: 10 })
  const sent = listResources.mock.calls.length
  act(() => search().stop())
  expect(result("dev")).toMatchObject({ state: "stopped", done: 1 })
  expect(names(result("dev"))).toEqual(["kind0-1"])
  await act(async () => {
    for (const go of waiting) go()
  })
  expect(listResources).toHaveBeenCalledTimes(sent)
  expect(names(result("dev"))).toEqual(["kind0-1"])
})

it("closing sends no more, and results of tabs closed midway are not shown since they cannot be opened", async () => {
  const { settle, result, shown, rerender, unmount, search, listResources } =
    setup()
  await settle()
  shown.tabs = [tab("dev")]
  rerender()
  expect(result("staging")).toMatchObject({
    state: "blocked",
    reason: "This tab was closed.",
    groups: [],
  })
  listResources.mockClear()
  // Close while checking
  act(() => search().start())
  unmount()
  await act(async () => {})
  expect(listResources.mock.calls.length).toBeLessThanOrEqual(1)
})

it("an all-kinds search limited to 2 namespaces reads only rejected kinds per namespace", async () => {
  const { settle, search, result, listResources } = setup(
    { text: "(namespace=a OR namespace=b)", kind: null },
    {
      tabs: [tab("dev")],
      list: (_, kind, name) => {
        if (kind === SERVICE_KIND && name !== "a")
          throw new RefusedError(403, `forbidden ${name}`)
        return tableOf(kind)
      },
    },
  )
  await settle()
  await act(async () => search().start())
  expect(
    listResources.mock.calls.map(([, kind, , , name]) => [kind.kind, name]),
  ).toEqual([
    ["Pod", undefined],
    ["Service", undefined],
    ["Service", "a"],
    ["Service", "b"],
  ])
  expect(result("dev").failed).toEqual([
    { kind: "Services", namespace: "b", reason: "forbidden b", refused: false },
  ])
})
