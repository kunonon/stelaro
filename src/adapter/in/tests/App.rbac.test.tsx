import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, MAP, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import {
  CLUSTER_ROLE_BINDING_KIND,
  CLUSTER_ROLE_KIND,
  ROLE_BINDING_KIND,
  ROLE_KIND,
  SERVICE_ACCOUNT_KIND,
} from "@/domain/resource"
import { mapPod } from "@/domain/tests/cluster-map-data"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const dialog = () => within(screen.getByRole("dialog"))

const binding = {
  apiVersion: "rbac.authorization.k8s.io/v1",
  kind: "RoleBinding",
  metadata: { name: "devs-read", namespace: "kube-system", uid: "u-b" },
  roleRef: { kind: "ClusterRole", name: "reader" },
  subjects: [
    { kind: "Group", name: "devs" },
    { kind: "ServiceAccount", name: "app" },
  ],
}
const reader = {
  apiVersion: "rbac.authorization.k8s.io/v1",
  kind: "ClusterRole",
  metadata: { name: "reader", uid: "u-r" },
  rules: [{ apiGroups: [""], resources: ["secrets"], verbs: ["get"] }],
}

const user = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "web-1", namespace: "kube-system", uid: "u-w" },
  spec: {
    containers: [
      { name: "app", envFrom: [{ secretRef: { name: "secrets-1" } }] },
    ],
  },
}

// A cluster with RBAC kinds. The Pod runs as the ServiceAccount app.
// denied lists kinds whose list is rejected; unreadable is a kind whose body read is rejected.
async function openRbac(denied: string[] = [], unreadable = "") {
  const { api } = fakeApi()
  const { listKinds, getResource } = api
  api.listKinds = async (connectionId) => {
    const list = await listKinds(connectionId)
    return {
      ...list,
      kinds: [
        ...list.kinds,
        ...[
          SERVICE_ACCOUNT_KIND,
          ROLE_KIND,
          CLUSTER_ROLE_KIND,
          ROLE_BINDING_KIND,
          CLUSTER_ROLE_BINDING_KIND,
        ].map(({ label: _, ...kind }) => ({ ...kind, shortNames: [] })),
      ],
    }
  }
  api.getResource = async (connectionId, target) => {
    if (target.kind.kind === unreadable)
      throw new Error(`${unreadable} is forbidden`)
    if (target.kind.kind === "RoleBinding") return binding
    if (target.kind.kind === "ClusterRole") return reader
    const body = (await getResource(connectionId, target)) as object
    return target.kind.kind === "Pod"
      ? {
          ...body,
          spec: {
            serviceAccountName: "app",
            containers: [
              { name: "app", securityContext: { privileged: true } },
            ],
          },
        }
      : body
  }
  const readObjects = vi
    .spyOn(api, "readObjects")
    .mockImplementation(async (_, { kind }) => {
      if (denied.includes(kind))
        return {
          kind: "refused",
          code: 403,
          error: `${kind} list is forbidden`,
          retryable: false,
        }
      return {
        kind: "read",
        readAt: 1,
        table: {
          columns: [],
          truncated: false,
          rows: (kind === "RoleBinding"
            ? [binding]
            : kind === "ClusterRole"
              ? [reader]
              : kind === "Pod"
                ? [user]
                : []
          ).map((object) => ({
            key: object.metadata.uid,
            name: object.metadata.name,
            namespace: null,
            cells: [],
            object,
          })),
        } as never,
      }
    })
  await openCluster(api)
  return { api, readObjects }
}

it("from a Pod's Security, opens Permissions, follows to Binding, Role and Group permissions, and goes back", async () => {
  const { readObjects } = await openRbac()
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  // Starts closed and shows only the key points.
  const security = await dialog().findByRole("button", { name: "Security" })
  dialog().getByText("1 flagged setting")
  fireEvent.click(security)
  dialog().getByText("Privileged containers have full access to the node")
  fireEvent.click(dialog().getByRole("button", { name: "Show permissions" }))

  // Where it opens, Permissions is selected from the start.
  await dialog().findByRole("heading", { name: "app" })
  const table = await dialog().findByRole("region", {
    name: "Sensitive permissions",
  })
  expect(table.textContent).toContain("get: secrets")
  expect(
    dialog()
      .getByRole("tab", { name: "Permissions" })
      .getAttribute("aria-selected"),
  ).toBe("true")
  dialog().getByText(
    "Only RBAC is evaluated. Other authorizers may allow more.",
  )

  fireEvent.click(
    within(table).getByRole("button", { name: "Open RoleBinding/devs-read" }),
  )
  const group = await dialog().findByRole("button", {
    name: "Show permissions of Group devs",
  })
  dialog().getByRole("button", {
    name: "Show permissions of ServiceAccount kube-system/app",
  })
  readObjects.mockClear()
  group.focus()
  fireEvent.click(group)
  await dialog().findByRole("heading", { name: "Permissions of Group devs" })
  // The working screen also reads RBAC and shows down to the permission rows.
  await dialog().findByRole("region", {
    name: "Permissions: Namespace kube-system",
  })
  expect(readObjects).toHaveBeenCalledTimes(4)
  fireEvent.click(
    dialog().getByRole("button", { name: "Back to RoleBinding devs-read" }),
  )
  await waitFor(() => expect(document.activeElement).toBe(group))

  fireEvent.click(
    dialog().getByRole("button", { name: "Open ClusterRole/reader" }),
  )
  const bound = await dialog().findByRole("region", { name: "Bound to" })
  expect(bound.textContent).toContain("Namespace kube-system")
  dialog().getByRole("region", { name: "Rules" })
})

const openSecret = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Secrets" }))
  fireEvent.click(await screen.findByRole("cell", { name: "secrets-1" }))
  await screen.findByRole("dialog")
  fireEvent.click(dialog().getByRole("tab", { name: "Access" }))
}

it("even a Secret whose body cannot be read gets an Access answer, and going back returns to Access", async () => {
  const { readObjects } = await openRbac([], "Secret")
  await openSecret()
  const readers = await dialog().findByRole("region", {
    name: "Can read this Secret",
  })
  expect(readers.textContent).toContain("Group devs")
  expect(dialog().getByRole("alert").textContent).toContain(
    "Secret is forbidden",
  )
  const pods = await dialog().findByRole("region", { name: "Pods that use it" })
  expect(pods.textContent).toContain("web-1")
  // This Role does not allow creating Pods or exec.
  expect(dialog().getAllByText("None in RBAC.")).toHaveLength(2)
  expect(dialog().queryByText("Incomplete")).toBeNull()
  // The Pod list is read only once.
  expect(
    readObjects.mock.calls.filter(([, { kind }]) => kind === "Pod"),
  ).toHaveLength(1)

  fireEvent.click(
    within(readers).getByRole("button", {
      name: "Show permissions of ServiceAccount kube-system/app",
    }),
  )
  await dialog().findByRole("heading", { name: "app" })
  fireEvent.click(
    dialog().getByRole("button", { name: "Back to Secret/secrets-1" }),
  )
  await dialog().findByRole("region", { name: "Can read this Secret" })
  expect(
    dialog().getByRole("tab", { name: "Access" }).getAttribute("aria-selected"),
  ).toBe("true")
})

it("shows Permissions even for a ServiceAccount whose body cannot be read", async () => {
  await openRbac([], "ServiceAccount")
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await dialog().findByRole("button", { name: "Security" }))
  fireEvent.click(dialog().getByRole("button", { name: "Show permissions" }))
  await dialog().findByRole("region", { name: "Sensitive permissions" })
  dialog().getByText("ServiceAccount is forbidden")
})

it("when Roles and Pods cannot be read, Access lists peers of readable Bindings and does not say there are none", async () => {
  await openRbac(["ClusterRole", "Pod"])
  await openSecret()
  const unread = await dialog().findByRole("region", {
    name: "Bindings without rules",
  })
  expect(unread.textContent).toContain("Group devs")
  expect(unread.textContent).toContain("RoleBinding/devs-read")
  dialog().getByText("Incomplete: not everything could be read")
  expect(
    dialog().getAllByText("None found in what could be read.").length,
  ).toBeGreaterThan(1)
  await dialog().findByText(
    "No pod with this Secret was found in what could be read.",
  )
  expect(dialog().queryByText("None in RBAC.")).toBeNull()
})

// Moves from the Security section of Pod pods-1 to the map.
async function showOnMap() {
  fireEvent.click(await screen.findByRole("cell", { name: "pods-1" }))
  const show = () => dialog().queryByRole("button", { name: "Show on map" })
  await dialog().findByRole("button", { name: "Security" })
  // The section's open state carries over between tabs, so the second time it is open.
  if (!show())
    fireEvent.click(dialog().getByRole("button", { name: "Security" }))
  fireEvent.click(dialog().getByRole("button", { name: "Show on map" }))
}
const shownPod = () =>
  screen.findByRole("complementary", { name: "Selection" }).then(within)

it("Show on map in Security selects the Pod and moves to the heading even if hidden by filter and scope", async () => {
  const { api } = await openRbac()
  const scopes: (string | undefined)[] = []
  api.clusterMap = async (_, __, ___, namespace) => {
    scopes.push(namespace)
    return {
      ...MAP,
      scope: namespace ?? null,
      pods: [
        ...MAP.pods,
        mapPod("kube-system", "pods-1", { uid: "uid-of-body" }),
      ].filter((pod) => !namespace || pod.namespace === namespace),
    }
  }
  await showOnMap()
  const heading = (await shownPod()).getByRole("heading", { name: "pods-1" })
  await waitFor(() => expect(document.activeElement).toBe(heading))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(
    screen
      .getByRole("button", { name: /^Pod pods-1:/ })
      .getAttribute("aria-pressed"),
  ).toBe("true")

  // Hide with a filter, select another Pod, then ask again.
  fireEvent.click(screen.getByRole("button", { name: /^Pod web-a:/ }))
  const filter = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "Filter map" })
  fireEvent.change(filter(), { target: { value: "web" } })
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /^Pod pods-1:/ })).toBeNull(),
  )
  fireEvent.click(screen.getByRole("button", { name: "Pods" }))
  await showOnMap()
  await screen.findByRole("button", { name: /^Pod pods-1:/ })
  expect(filter().value).toBe("")
  ;(await shownPod()).getByRole("heading", { name: "pods-1" })

  // If the scope is narrowed to another namespace, ask instead of changing it silently.
  fireEvent.click(
    screen.getByRole("button", { name: "Map scope: All namespaces" }),
  )
  const name = await screen.findByRole("textbox", { name: "Namespace name" })
  fireEvent.change(name, { target: { value: "shop" } })
  fireEvent.submit(name.closest("form") as HTMLFormElement)
  await screen.findByRole("button", { name: /^Pod web-a:/ })
  fireEvent.click(screen.getByRole("button", { name: "Pods" }))
  await showOnMap()
  await screen.findByText(
    "Pod pods-1 is in namespace kube-system, but the map shows only namespace shop.",
  )
  screen.getByRole("button", { name: "Map scope: shop" })
  expect(scopes[scopes.length - 1]).toBe("shop")
  const answer = screen.getByRole("button", { name: "Show kube-system" })
  await waitFor(() => expect(document.activeElement).toBe(answer))
  fireEvent.click(answer)
  await screen.findByRole("button", { name: "Map scope: kube-system" })
  ;(await shownPod()).getByRole("heading", { name: "pods-1" })
  expect(scopes[scopes.length - 1]).toBe("kube-system")
})

it("Show on map for a Pod not on the map says so and whether the Pods were not read completely", async () => {
  const { api } = await openRbac()
  let truncated: string[] = []
  api.clusterMap = async () => ({ ...MAP, truncated })
  await showOnMap()
  await screen.findByText(
    "Pod pods-1 is not on this map. It may have been deleted, or created after the map was read.",
  )
  // Focus left with nowhere to go after closing the pane moves to the notice button. The button's
  // description is the notice text.
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", {
        name: "Dismiss",
        description: /is not on this map/,
      }),
    ),
  )
  truncated = ["Pod"]
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await screen.findByText(
    "Pod pods-1 is not on this map. Not all Pods could be read.",
  )
  // Selecting something else dismisses the notice.
  fireEvent.click(screen.getByRole("button", { name: /^Pod web-a:/ }))
  expect(screen.queryByText(/is not on this map/)).toBeNull()
})

it("with half-written YAML, Show on map asks first", async () => {
  await openRbac()
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await dialog().findByRole("tab", { name: "YAML" }))
  fireEvent.change(await dialog().findByRole("textbox", { name: "Manifest" }), {
    target: { value: "edited: true" },
  })
  fireEvent.click(dialog().getByRole("tab", { name: "Overview" }))
  fireEvent.click(await dialog().findByRole("button", { name: "Security" }))
  fireEvent.click(dialog().getByRole("button", { name: "Show on map" }))
  expect(screen.queryByRole("region", { name: "Cluster Map" })).toBeNull()
  fireEvent.click(dialog().getByRole("button", { name: /^Discard/ }))
  await screen.findByRole("region", { name: "Cluster Map" })
})
