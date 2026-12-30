import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { NAMESPACE_CHECK_DELAY_MS } from "@/adapter/in/hooks/useResourceSearch"
import {
  chooseAction,
  fakeApi,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import type { ResourceRow } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const box = () =>
  screen.getByRole<HTMLInputElement>("combobox", { name: "Search resources" })

const INSTANCE = "app.kubernetes.io/instance"

// Adds labels to the resource opened in the detail.
function labelledApi(labels: Record<string, string>) {
  const { api, listed } = fakeApi()
  const getResource: ClusterApi["getResource"] = async (...args) => {
    const object = (await api.getResource(...args)) as {
      metadata: Record<string, unknown>
    }
    return { ...object, metadata: { ...object.metadata, labels } }
  }
  return { api: { ...api, getResource }, listed }
}

it("Show app closes the pane and searches all kinds for the same app in the namespace, reading only its URLs", async () => {
  const { api, listed } = labelledApi({ [INSTANCE]: "web" })
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByRole("dialog")
  await screen.findByText("Running")
  listed.length = 0
  await chooseAction("Show app")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(box().value).toBe(
    "namespace=kube-system label:app.kubernetes.io/instance=web ",
  )
  await screen.findByRole("heading", { name: "Search results" })
  await waitFor(() => expect(listed.length).toBeGreaterThan(1))
  expect(listed.filter((call) => !call.includes("kube-system/"))).toEqual([])
})

it("without an app label, does not offer Show app", async () => {
  const { api } = labelledApi({ app: "web" })
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("button", { name: "Actions" }))
  await screen.findByRole("menuitem", { name: "Show resources in kube-system" })
  expect(screen.queryByRole("menuitem", { name: "Show app" })).toBeNull()
})

it("pressing a label search button on details opened from the map moves to the list and searches", async () => {
  const { api } = labelledApi({ app: "web" })
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const shop = await screen.findByRole("group", { name: "Namespace shop" })
  fireEvent.click(
    within(shop).getByTitle("Deployment web: 1/2 ready (failing)"),
  )
  fireEvent.click(await screen.findByRole("button", { name: "Open details" }))
  await screen.findByRole("dialog")
  fireEvent.click(await screen.findByRole("button", { name: /^Labels/ }))
  fireEvent.click(
    screen.getByRole("button", { name: "Find resources with app=web" }),
  )
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(box().value).toBe("namespace=shop label:app=web ")
  await screen.findByRole("heading", { name: "Search results" })
})

it("typing just an IP after default kind= and namespace= offers finding the owner, and results open details", async () => {
  const { api } = fakeApi()
  const readObjects = vi.fn<ClusterApi["readObjects"]>(async (_id, kind) => ({
    kind: "read",
    readAt: 0,
    table: {
      columns: [],
      rows:
        kind.kind === "Pod"
          ? [
              {
                key: "1",
                name: "web-9",
                namespace: "shop",
                cells: [],
                object: { status: { phase: "Running", podIP: "10.42.1.17" } },
              },
            ]
          : [],
      truncated: false,
    },
  }))
  await openCluster({ ...api, readObjects })
  fireEvent.focus(box())
  const find = () =>
    screen.queryByRole("option", { name: "Find owner of 10.42.1.17" })
  for (const text of ["kind=Pod 10.42.1", "kind=Pod web 10.42.1.17"]) {
    fireEvent.change(box(), { target: { value: text } })
    expect(find(), text).toBeNull()
  }
  fireEvent.change(box(), {
    target: { value: "kind=Pod namespace=shop 10.42.1.17" },
  })
  expect(readObjects).not.toHaveBeenCalled()
  fireEvent.click(find() as HTMLElement)
  const pane = await screen.findByRole("dialog")
  fireEvent.click(
    await within(pane).findByRole("button", { name: "Open Pod/web-9" }),
  )
  await screen.findByText("Pod in shop")
  expect(screen.getAllByRole("dialog")).toHaveLength(1)
})

it("on a cut-off list, Enter sends the condition and re-reads, ↻ uses it too; Enter after that moves to table", async () => {
  const { api } = fakeApi()
  const calls: string[] = []
  const row = (name: string): ResourceRow => ({
    key: name,
    name,
    namespace: "shop",
    cells: ["shop", name],
    object: { metadata: { labels: { app: name.slice(0, 3) } } },
  })
  await openCluster({
    ...api,
    listResources: async (_id, kind, field, label) => {
      if (kind.kind === "Pod")
        calls.push([label, field].filter(Boolean).join("&"))
      return {
        columns: ["Namespace", "Name"],
        rows: [row(label ? "web-9" : "pods-1")],
        truncated: kind.kind === "Pod" && !label,
      }
    },
  })
  expect(calls).toEqual([""])
  fireEvent.change(box(), { target: { value: "kind=Pod label:app=web" } })
  await screen.findByText(
    "No matches in the first 5,000 items. Press Enter or add a space to search the rest.",
  )
  box().focus()
  fireEvent.keyDown(box(), { key: "Enter" })
  await screen.findByRole("cell", { name: "web-9" })
  expect(calls).toEqual(["", "app=web"])
  expect(document.activeElement).toBe(box())
  within(screen.getByRole("region", { name: "Pods" })).getByText("1 item")
  expect(screen.queryByText(/Only the first 5,000 items/)).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await waitFor(() => expect(calls).toEqual(["", "app=web", "app=web"]))
  await act(async () => {})
  box().focus()
  fireEvent.keyDown(box(), { key: "Enter" })
  expect(document.activeElement?.closest("[role=grid]")).not.toBeNull()

  // Removing the condition re-reads the original list.
  fireEvent.change(box(), { target: { value: "kind=Pod " } })
  await screen.findByRole("cell", { name: "pods-1" })
  await waitFor(() => expect(calls[3]).toBe(""))
  await act(
    () =>
      new Promise((resolve) =>
        setTimeout(resolve, NAMESPACE_CHECK_DELAY_MS * 2),
      ),
  )
  expect(calls).toHaveLength(4)
})

it("while re-reading all-kinds search with a condition, neither says nothing was found nor shows a count", async () => {
  const { api } = fakeApi()
  let answer = () => {}
  const waiting = new Promise<void>((resolve) => {
    answer = resolve
  })
  await openCluster({
    ...api,
    listResources: async (_id, kind, _field, label) => {
      if (label) await waiting
      const pods = kind.kind === "Pod"
      const name = label ? "web-9" : "pods-1"
      return {
        columns: ["Namespace", "Name"],
        rows: pods
          ? [
              {
                key: name,
                name,
                namespace: "shop",
                cells: ["shop", name],
                object: { metadata: { labels: { app: name.slice(0, 3) } } },
              },
            ]
          : [],
        truncated: pods && !label,
      }
    },
  })
  fireEvent.change(box(), { target: { value: "label:app=web " } })
  await screen.findByText(/^Only the first items of these kinds/)
  await act(async () => {})
  expect(screen.queryByText(/^No matches/)).toBeNull()
  expect(screen.queryByText("0 matches")).toBeNull()
  screen.getByText("Searching all kinds…")
  answer()
  await screen.findByRole("cell", { name: "web-9" })
  // The same text also enters the search box's live region later, so look only inside the results
  // section.
  const results = screen.getByRole("region", { name: "Search results" })
  await within(results).findByText("1 match")
})
