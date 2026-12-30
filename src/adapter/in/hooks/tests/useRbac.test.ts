import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import {
  useBoundTo,
  usePermissions,
  usePermissionsWork,
  useSecretAccess,
} from "@/adapter/in/hooks/useRbac"
import { useUsedBy } from "@/adapter/in/hooks/useUsedBy"
import {
  CLUSTER_ROLE_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
  ROLE_KIND,
  SERVICE_ACCOUNT_KIND,
} from "@/domain/resource"

afterEach(cleanup)

const SECRET_KIND = RESOURCE_KINDS.filter(({ kind }) => kind === "Secret")[0]

const objects: Record<string, object[]> = {
  clusterroles: [
    {
      kind: "ClusterRole",
      metadata: { name: "reader" },
      rules: [
        { apiGroups: [""], resources: ["secrets", "pods/exec"], verbs: ["*"] },
      ],
    },
  ],
  rolebindings: [
    {
      kind: "RoleBinding",
      metadata: { name: "app-reads", namespace: "shop" },
      roleRef: { kind: "ClusterRole", name: "reader" },
      subjects: [
        { kind: "ServiceAccount", name: "app" },
        { kind: "Group", name: "devs" },
      ],
    },
  ],
  pods: [
    {
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name: "web-1", uid: "u-web" },
      spec: {
        containers: [{ name: "app", envFrom: [{ secretRef: { name: "db" } }] }],
      },
    },
  ],
}

// denied is "kind" or "kind namespace". With only the kind, refuses only the all-namespaces read.
function setup<T>(
  hook: (context: DetailContext) => T,
  change: Partial<DetailContext>,
  denied: string[] = [],
) {
  const state = { denied, truncated: [] as string[] }
  const readObjects = vi.fn(
    async (
      _: string,
      { plural }: ResourceKind,
      { namespace }: { namespace?: string },
    ) =>
      state.denied.includes(namespace ? `${plural} ${namespace}` : plural)
        ? {
            kind: "refused",
            code: 403,
            error: `${plural} is forbidden`,
            retryable: false,
          }
        : {
            kind: "read",
            readAt: 1,
            table: {
              columns: [],
              rows: (objects[plural] ?? []).map((object, at) => ({
                key: String(at),
                object,
              })),
              truncated: state.truncated.includes(plural),
            },
          },
  )
  const refusals = new Map<string, string>()
  const context = (more: Partial<DetailContext>) =>
    ({
      api: { readObjects },
      connectionId: "c1",
      kinds: [],
      object: {},
      live: false,
      visible: true,
      active: true,
      tab: "overview",
      permissionsOf: null,
      reconnects: 0,
      refusals,
      isOpen: () => true,
      openRelated: () => null,
      brief: (reason: string) => reason,
      ...change,
      ...more,
    }) as unknown as DetailContext
  const view = renderHook(
    (more: Partial<DetailContext>) => hook(context(more)),
    { initialProps: {} },
  )
  const asked = () =>
    readObjects.mock.calls
      .map(([, { plural }, { namespace }]) =>
        namespace ? `${plural} ${namespace}` : plural,
      )
      .sort()
  return { ...view, readObjects, asked, state }
}

const account = {
  target: { kind: SERVICE_ACCOUNT_KIND, namespace: "shop", name: "app" },
}
const secret = {
  target: { kind: SECRET_KIND, namespace: "shop", name: "db" },
}

it("does not read Permissions until the tab is opened, and does not re-read when switching back and forth", async () => {
  const view = setup(usePermissions, account)
  expect(view.readObjects).not.toHaveBeenCalled()
  view.rerender({ tab: "permissions" })
  await waitFor(() =>
    expect(view.result.current?.permissions?.scopes).toMatchObject([
      { namespace: "shop", lines: [{ resources: "secrets, pods/exec" }] },
    ]),
  )
  expect(view.asked()).toEqual([
    "clusterrolebindings",
    "clusterroles",
    "rolebindings",
    "roles",
  ])
  expect(view.result.current?.gaps).toEqual([])
  view.rerender({ tab: "overview" })
  view.rerender({ tab: "permissions" })
  expect(view.readObjects).toHaveBeenCalledTimes(4)
})

it("reads only that namespace and marks it incomplete when the all-namespaces read is refused, and resends on Refresh", async () => {
  const view = setup(usePermissions, account, ["roles", "rolebindings"])
  view.rerender({ tab: "permissions" })
  await waitFor(() =>
    expect(view.result.current?.permissions?.scopes).toHaveLength(1),
  )
  expect(view.asked()).toEqual([
    "clusterrolebindings",
    "clusterroles",
    "rolebindings",
    "rolebindings shop",
    "roles",
    "roles shop",
  ])
  expect(view.result.current?.gaps).toEqual([
    "Could not read Roles in all namespaces: roles is forbidden",
    "Only Roles in namespace shop were read.",
    "Could not read RoleBindings in all namespaces: rolebindings is forbidden",
    "Only RoleBindings in namespace shop were read.",
  ])
  // After permission is granted, Refresh can read everything.
  view.state.denied = []
  act(() => view.result.current?.refresh())
  await waitFor(() => expect(view.result.current?.gaps).toEqual([]))
})

it("counts it as incomplete even when a kind was cut off at the limit", async () => {
  const view = setup(usePermissions, account)
  view.state.truncated = ["clusterrolebindings"]
  view.rerender({ tab: "permissions" })
  await waitFor(() =>
    expect(view.result.current?.gaps).toEqual([
      expect.stringContaining("Only the first 5,000 ClusterRoleBindings"),
    ]),
  )
})

it("reads only the namespace's RoleBindings for a Role, and all namespaces for a ClusterRole", async () => {
  const role = setup(useBoundTo, {
    target: { kind: ROLE_KIND, namespace: "shop", name: "reader" },
    object: { kind: "Role", metadata: { name: "reader", namespace: "shop" } },
    live: true,
  })
  await waitFor(() => expect(role.result.current?.found?.bindings).toEqual([]))
  expect(role.asked()).toEqual(["rolebindings shop"])

  const cluster = setup(
    useBoundTo,
    {
      target: { kind: CLUSTER_ROLE_KIND, namespace: null, name: "reader" },
      object: { kind: "ClusterRole", metadata: { name: "reader" } },
      live: true,
    },
    ["clusterrolebindings"],
  )
  await waitFor(() =>
    expect(cluster.result.current?.found?.bindings).toMatchObject([
      { name: "app-reads" },
    ]),
  )
  expect(cluster.asked()).toEqual(["clusterrolebindings", "rolebindings"])
  expect(cluster.result.current?.gaps).toEqual([
    "Could not read ClusterRoleBindings: clusterrolebindings is forbidden",
  ])
})

it("does not re-read a narrower scope when refused after opening from a cluster-wide kind", async () => {
  const view = setup(
    usePermissionsWork,
    {
      target: { kind: CLUSTER_ROLE_KIND, namespace: null, name: "reader" },
      // While a work screen is open, the tab contents are not shown.
      visible: false,
    },
    ["rolebindings"],
  )
  expect(view.result.current).toBeNull()
  expect(view.readObjects).not.toHaveBeenCalled()
  view.rerender({ permissionsOf: { kind: "Group", name: "devs" } })
  await waitFor(() =>
    expect(view.result.current?.gaps).toEqual([
      "Could not read RoleBindings in all namespaces: rolebindings is forbidden",
    ]),
  )
  expect(view.result.current?.title).toBe("Permissions of Group devs")
  expect(view.asked()).toHaveLength(4)
})

it("reads Pods for Access even with Used by closed, and does not read the Secret", async () => {
  const view = setup(
    (context) => useSecretAccess(context, useUsedBy(context)),
    { ...secret, isOpen: () => false },
  )
  expect(view.readObjects).not.toHaveBeenCalled()
  view.rerender({ tab: "access" })
  await waitFor(() =>
    expect(view.result.current?.access?.exec).toMatchObject([
      { subject: { kind: "Group", name: "devs" }, how: ["create"] },
      { subject: { kind: "ServiceAccount", name: "app" }, how: ["create"] },
    ]),
  )
  expect(view.result.current?.pods).toMatchObject([
    { name: "web-1", readable: true },
  ])
  expect(view.result.current?.access?.read).toHaveLength(2)
  expect(view.asked()).toContain("roles shop")
  expect(view.asked()).toContain("rolebindings shop")
  expect(view.asked().join(" ")).not.toContain("secrets")
  const count = view.readObjects.mock.calls.length
  view.rerender({ tab: "overview" })
  view.rerender({ tab: "access" })
  expect(view.readObjects).toHaveBeenCalledTimes(count)
})

it("does not say no Pod is using it when Pods cannot be read", async () => {
  const view = setup(
    (context) => useSecretAccess(context, useUsedBy(context)),
    { ...secret, tab: "access" },
    ["pods shop"],
  )
  await waitFor(() =>
    expect(view.result.current?.podsNote).toBe(
      "Could not read Pods: pods is forbidden",
    ),
  )
})
