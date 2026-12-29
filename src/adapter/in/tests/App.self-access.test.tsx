import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  fakeApi,
  nextFrame,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import type { AccessQuestion } from "@/domain/access"
import type { Operation } from "@/domain/operation"
import { RefusedError } from "@/domain/refused"
import type { ClusterApi } from "@/port/cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const connection = () => screen.getByRole("group", { name: "Connection" })
const chooseMenu = async (name: string) => {
  fireEvent.click(within(connection()).getByRole("button", { name: /^dev/ }))
  fireEvent.click(await screen.findByRole("menuitem", { name }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await act(async () => {})
}
const button = (name: string | RegExp) => screen.getByRole("button", { name })

const refusal = (id: number, connectionId: string): Operation => ({
  id,
  kind: "api",
  context: "dev",
  connectionId,
  purpose: null,
  request: {
    verb: "list",
    group: "",
    version: "v1",
    resource: "secrets",
    namespace: "shop",
    name: null,
    subresource: null,
  },
  batch: null,
  action: "GET",
  target: "https://dev:6443/api/v1/namespaces/shop/secrets",
  startedAt: id,
  durationMs: 5,
  status: 403,
  auditId: null,
  answeredAt: null,
  bytes: 0,
  error: null,
  cancelled: false,
  unsent: false,
  expected: null,
  warnings: [],
  stream: false,
})

it("shows the version on the connection row and updates it on reconnect; identity is read only while details open", async () => {
  const { api } = fakeApi()
  const whoAmI = vi.spyOn(api, "whoAmI")
  await openCluster(api)
  expect(within(connection()).getByText("v1.33.4")).toBeTruthy()
  expect(whoAmI).not.toHaveBeenCalled()

  await chooseMenu("Connection Details…")
  const popup = await screen.findByRole("dialog", {
    name: "Connection Details",
  })
  await waitFor(() => expect(popup.textContent).toContain("alice"))
  expect(whoAmI).toHaveBeenCalledExactlyOnceWith("c1")
  // The full version is shown after the identity.
  expect(
    within(popup)
      .getAllByRole("term")
      .map((term) => term.textContent),
  ).toEqual(["Username", "Groups", "Kubernetes version"])
  fireEvent.keyDown(popup, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  api.reconnect = async () => ({
    certificate: null,
    version: { gitVersion: "v1.34.1", major: "1", minor: "34" },
  })
  fireEvent.click(button("Reconnect"))
  await waitFor(() =>
    expect(within(connection()).getByText("v1.34.1")).toBeTruthy(),
  )
  expect(within(connection()).queryByText("v1.33.4")).toBeNull()
  // Do not keep the previous user's values; re-read when opened.
  await chooseMenu("Connection Details…")
  await waitFor(() => expect(whoAmI).toHaveBeenCalledTimes(2))
})

it("if a list is 403, Connection Details can be opened from below the reason", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  api.listResources = async () => {
    throw new RefusedError(403, "nodes is forbidden")
  }
  fireEvent.click(button("Nodes"))
  await screen.findByText("Nodes is forbidden")
  const opener = button("Connection Details…")
  opener.focus()
  fireEvent.click(opener)
  const popup = await screen.findByRole("dialog", {
    name: "Connection Details",
  })
  await waitFor(() => expect(popup.textContent).toContain("alice"))
})

it("disables Delete for a permission found missing, and it can be pressed after Refresh once permitted", async () => {
  const { api } = fakeApi()
  let verbs = ["get", "list"]
  api.ownRules = async () => ({
    kind: "read",
    readAt: Date.now(),
    incomplete: false,
    rules: [{ verbs, apiGroups: [""], resources: ["pods"], resourceNames: [] }],
  })
  await openCluster(api)
  await openPod()
  await waitFor(() =>
    expect(button("Delete").getAttribute("aria-disabled")).toBe("true"),
  )
  // The reason it cannot be pressed is given by the description, without asking on press.
  fireEvent.click(button("Delete"))
  expect(screen.queryByRole("alert")).toBeNull()

  verbs = ["*"]
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Refresh",
    }),
  )
  await waitFor(() =>
    expect(button("Delete").getAttribute("aria-disabled")).not.toBe("true"),
  )
})

const readOnlyRules = (api: ClusterApi) => {
  api.ownRules = async () => ({
    kind: "read",
    readAt: Date.now(),
    incomplete: false,
    rules: [
      {
        verbs: ["get", "list"],
        // Allow only Attach, to see that it is not confused with the answer for Shell.
        apiGroups: ["", "apps"],
        resources: ["pods", "deployments", "pods/attach"],
        resourceNames: [],
      },
    ],
  })
}
const reasonOf = (element: HTMLElement) =>
  document.getElementById(element.getAttribute("aria-describedby") ?? "")
    ?.textContent ?? ""

it("without permission to add containers, can still open Debug and create a copy if allowed to create Pods", async () => {
  const { api } = fakeApi()
  api.ownRules = async () => ({
    kind: "read",
    readAt: Date.now(),
    incomplete: false,
    rules: [
      {
        verbs: ["get", "list", "create"],
        apiGroups: [""],
        resources: ["pods", "pods/exec"],
        resourceNames: [],
      },
    ],
  })
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(await screen.findByRole("button", { name: "Debug…" }))
  const add = await screen.findByRole("button", { name: "Add and connect" })
  await waitFor(() =>
    expect(reasonOf(add)).toContain(
      "not allowed to patch pods/ephemeralcontainers in",
    ),
  )
  expect(add.getAttribute("aria-disabled")).toBe("true")
  // The options below are folded on the add screen.
  if (!screen.queryByRole("checkbox", { name: /^Debug a copy/ }))
    fireEvent.click(button("More options"))
  fireEvent.click(screen.getByRole("checkbox", { name: /^Debug a copy/ }))
  expect(button("Create and connect").getAttribute("aria-disabled")).not.toBe(
    "true",
  )
})

it("with read-only permissions, disables terminal, forwarding, files and save with reasons, with no lock", async () => {
  const { api } = fakeApi()
  readOnlyRules(api)
  await openCluster(api)
  await openPod()
  const barred = async (tab: string, name: string | RegExp, need: string) => {
    fireEvent.click(screen.getByRole("tab", { name: tab }))
    await waitFor(() => {
      expect(button(name).getAttribute("aria-disabled")).toBe("true")
      expect(reasonOf(button(name))).toContain(`not allowed to ${need} in`)
    })
  }
  await barred("Terminal", "Shell", "get pods/exec")
  await barred("Terminal", "Debug…", "patch pods/ephemeralcontainers")
  expect(button("Attach").getAttribute("aria-disabled")).not.toBe("true")
  await barred("Ports", "Forward", "get pods/portforward")
  await barred("Files", "Download…", "get pods/exec")
  await barred("Files", "Choose files…", "get pods/exec")
  await barred("YAML", "Review and save", "update pods")
  expect(button("Review and save").querySelector("svg")).toBeNull()
})

it("on a read-only Deployment, disables Restart, Scale and Pause rollout with the permission each needs", async () => {
  const { api } = fakeApi()
  readOnlyRules(api)
  await openCluster(api)
  fireEvent.click(button("Deployments"))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  await screen.findByRole("button", { name: "Pause rollout" })
  for (const [name, need] of [
    ["Restart", "patch deployments.apps"],
    ["Scale", "patch deployments.apps/scale"],
    ["Pause rollout", "patch deployments.apps"],
  ])
    await waitFor(() => {
      expect(button(name).getAttribute("aria-disabled")).toBe("true")
      expect(reasonOf(button(name))).toContain(`not allowed to ${need} in`)
    })
})

it("opens My Access from the connection name menu and shows allowances in a table", async () => {
  const { api } = fakeApi()
  const ownRules = vi.spyOn(api, "ownRules")
  await openCluster(api)
  await chooseMenu("My Access")
  const pane = within(screen.getByRole("dialog"))
  expect(pane.getByRole("heading", { name: "My Access" })).toBeTruthy()
  const pods = await pane.findByRole("region", { name: /^Pod actions in/ })
  expect(within(pods).getAllByText("Yes")).toHaveLength(6)
  // Not re-read in the background. Cluster-wide kinds are not read until opened.
  expect(ownRules).toHaveBeenCalledTimes(1)
})

it("even opened from another cluster's tab, checks on the rejected connection and uses its user name in the body", async () => {
  const { api, operations } = fakeApi()
  const asked: [string, AccessQuestion][] = []
  api.reviewAccess = async (id, question) => {
    asked.push([id, question])
    return {
      kind: "read",
      readAt: 1,
      allowed: false,
      reason: "",
      evaluationError: "",
    }
  }
  api.whoAmI = async (id) => ({
    kind: "read",
    readAt: 1,
    supported: true,
    username: `user-of-${id}`,
    uid: "",
    groups: [],
    extra: {},
  })
  await openCluster(api)
  // While the second tab (c2) is selected, open from c1's 403.
  fireEvent.click(button("New Tab"))
  await screen.findByDisplayValue("dev")
  fireEvent.click(button("Connect"))
  await waitFor(() =>
    expect(screen.getAllByRole("tab", { name: /^dev/ })).toHaveLength(2),
  )
  await act(async () => {})
  fireEvent.click(button("Operation Log"))
  await screen.findByRole("region", { name: "Operation Log" })
  expect(screen.queryByRole("button", { name: /missing perm/ })).toBeNull()
  act(() => operations.emit([refusal(1, "c1")]))
  await nextFrame()
  fireEvent.click(
    await screen.findByRole("button", { name: "1 missing permission" }),
  )
  const request = await screen.findByRole("region", {
    name: /^Access request for/,
  })
  expect(asked.map(([id, { resource }]) => [id, resource])).toEqual([
    ["c1", "secrets"],
  ])
  expect(request.textContent).toContain("user-of-c1")
  expect(request.textContent).not.toContain("user-of-c2")
  // When all selections are cleared, show the reason the body disappeared.
  fireEvent.click(screen.getByRole("checkbox"))
  expect(
    screen.queryByRole("region", { name: /^Access request for/ }),
  ).toBeNull()
  expect(
    screen.getByText("Select a permission to build the request."),
  ).toBeTruthy()
})

it("opens the Forbidden text checker from the logs ⋯; with nothing selected, asks nothing", async () => {
  const { api } = fakeApi()
  const review = vi.spyOn(api, "reviewAccess")
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  fireEvent.click(
    await screen.findByRole("button", { name: "More log actions" }),
  )
  fireEvent.click(
    await screen.findByRole("menuitem", {
      name: "Explain a Forbidden message…",
    }),
  )
  const input = await screen.findByRole("textbox", {
    name: "Forbidden message from an application",
  })
  expect(review).not.toHaveBeenCalled()
  fireEvent.change(input, {
    target: {
      value:
        'secrets is forbidden: User "system:serviceaccount:shop:web" cannot list resource "secrets" in API group "" in the namespace "shop"',
    },
  })
  fireEvent.click(button("Explain"))
  await screen.findByText("Allowed now")
  expect(review).toHaveBeenCalledOnce()
})
