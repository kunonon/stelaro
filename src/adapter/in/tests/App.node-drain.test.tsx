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
  BUDGET_KIND,
  budgetOf,
  nodeOf,
  nodeWorld,
  podOf,
} from "@/adapter/in/hooks/tests/node-drain-world"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
vi.mock(
  "@/adapter/in/ui/diff-viewer",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

// The listed Node (nodes-1) has one Pod blocked by a PodDisruptionBudget.
function drainApi() {
  const { api } = fakeApi()
  const pod = podOf("web-1", "web", { spec: { nodeName: "nodes-1" } })
  const { world, api: cluster } = nodeWorld({
    pods: [pod],
    budgets: [budgetOf("web", 0)],
    nodes: [nodeOf("nodes-1"), nodeOf("nodes-2")],
  })
  const { getResource } = api
  // Delay the body read. Meanwhile, the screen opened from the row menu is not closed.
  let answer = () => {}
  api.getResource = (...args) =>
    args[1].kind.kind === "Node"
      ? new Promise((resolve) => {
          answer = () => resolve(world.nodes[0])
        })
      : getResource(...args)
  const { listKinds } = api
  api.listKinds = async (...args) => {
    const found = await listKinds(...args)
    return {
      ...found,
      kinds: [...found.kinds, { ...BUDGET_KIND, shortNames: [] }],
    }
  }
  api.readObjects = cluster.readObjects as unknown as typeof api.readObjects
  api.readObject = cluster.readObject as unknown as typeof api.readObject
  api.evictPod = cluster.evictPod
  api.changeObject = cluster.changeObject
  return { api, world, cluster, answer: () => act(async () => answer()) }
}

it("Drain check from a row menu, once started, continues with the pane closed; close question says it stays cordoned", async () => {
  const { api, world, cluster, answer } = drainApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Nodes" }))
  fireEvent.contextMenu(await screen.findByRole("cell", { name: "nodes-1" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Drain check" }))
  const pane = within(await screen.findByRole("dialog"))
  await pane.findByRole("heading", { name: "Drain nodes-1" })
  await pane.findByRole("region", {
    name: "PodDisruptionBudget blocks eviction now",
  })
  await answer()
  pane.getByRole("heading", { name: "Drain nodes-1" })
  pane.getByText(/^Checked at /)

  fireEvent.click(pane.getByRole("button", { name: "Cordon and drain node" }))
  // Move focus to the title of where it returned.
  await waitFor(() =>
    expect(document.activeElement?.textContent).toBe("nodes-1"),
  )
  fireEvent.click(pane.getByRole("button", { name: "Close" }))
  await screen.findByText(/^Draining nodes-1: 1 of 1 pod left/)
  expect(cluster.changeObject).toHaveBeenCalledTimes(1)
  expect(cluster.evictPod).not.toHaveBeenCalled()
  await waitFor(() =>
    expect(screen.getByRole("list", { name: "Waiting" }).textContent).toContain(
      "PodDisruptionBudget web allows 0 disruptions now",
    ),
  )
  fireEvent.click(screen.getByRole("button", { name: "Close dev" }))
  await screen.findByText(
    /leaves 1 queued change unsent\. Node nodes-1 stays cordoned\./,
  )
  fireEvent.click(screen.getByRole("button", { name: "Keep open" }))
  fireEvent.click(screen.getByRole("button", { name: "Stop" }))
  await screen.findByText(/^The drain of nodes-1 stopped\./)
  expect(world.pods).toHaveLength(1)
})

it("the check can be opened even Read-only, with only the start button disabled", async () => {
  const { api } = drainApi()
  await openCluster(api, undefined, undefined, { writable: false })
  fireEvent.click(screen.getByRole("button", { name: "Nodes" }))
  fireEvent.contextMenu(await screen.findByRole("cell", { name: "nodes-1" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Drain check" }))
  const pane = within(await screen.findByRole("dialog"))
  await pane.findByRole("region", {
    name: "PodDisruptionBudget blocks eviction now",
  })
  const start = pane.getByRole("button", { name: "Cordon and drain node" })
  expect(start.getAttribute("aria-disabled")).toBe("true")
  expect(
    pane.getByRole("button", { name: "Check again" }).hasAttribute("disabled"),
  ).toBe(false)
})

it("if the Node is changeable but eviction is not permitted, disables start so as not to leave only a cordon", async () => {
  const { api, cluster } = drainApi()
  const allow = (apiGroup: string, resource: string, verbs: string[]) => ({
    verbs,
    apiGroups: [apiGroup],
    resources: [resource],
    resourceNames: [],
  })
  api.ownRules = async () => ({
    kind: "read",
    readAt: Date.now(),
    rules: [allow("", "nodes", ["*"]), allow("*", "*", ["get", "list"])],
    incomplete: false,
  })
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Nodes" }))
  fireEvent.contextMenu(await screen.findByRole("cell", { name: "nodes-1" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Drain check" }))
  const pane = within(await screen.findByRole("dialog"))
  await pane.findByRole("region", {
    name: "PodDisruptionBudget blocks eviction now",
  })
  const start = pane.getByRole("button", { name: "Cordon and drain node" })
  await waitFor(() => expect(start.getAttribute("aria-disabled")).toBe("true"))
  fireEvent.click(start)
  expect(cluster.changeObject).not.toHaveBeenCalled()

  // After being granted permission, it can ask again with just this screen's button.
  api.ownRules = async () => ({
    kind: "read",
    readAt: Date.now(),
    rules: [allow("*", "*", ["*"])],
    incomplete: false,
  })
  fireEvent.click(pane.getByRole("button", { name: "Check again" }))
  await waitFor(() =>
    expect(start.getAttribute("aria-disabled")).not.toBe("true"),
  )
})

it("while re-checking, keeps the previous plan showing that it is checking, and does not send twice", async () => {
  const { api } = drainApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Nodes" }))
  fireEvent.contextMenu(await screen.findByRole("cell", { name: "nodes-1" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Drain check" }))
  const pane = within(await screen.findByRole("dialog"))
  const blocked = "PodDisruptionBudget blocks eviction now"
  await pane.findByRole("region", { name: blocked })
  const { readObjects } = api
  let release = () => {}
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const held = vi.fn<typeof readObjects>(async (...args) => {
    await waiting
    return readObjects(...args)
  })
  api.readObjects = held
  const again = pane.getByRole("button", { name: "Check again" })
  fireEvent.click(again)
  await pane.findByText("Checking again…")
  pane.getByRole("region", { name: blocked })
  pane.getByText(/^Checked at /)
  expect(again.getAttribute("aria-disabled")).toBe("true")
  await act(async () => {})
  const sent = held.mock.calls.length
  fireEvent.click(again)
  await act(async () => {})
  expect(held).toHaveBeenCalledTimes(sent)
  await act(async () => release())
  await waitFor(() => expect(pane.queryByText("Checking again…")).toBeNull())
})
