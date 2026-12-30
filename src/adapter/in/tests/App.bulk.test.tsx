import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import type { ObjectDeletion } from "@/domain/change"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const uid = (at: number) => `00000000-0000-4000-8000-00000000000${at}`

// Makes the Pod list 4 rows from pods-0 to pods-3. The finished Pods are given in `finished`.
function fourPods(finished: object[] = []) {
  const fake = fakeApi()
  const { api } = fake
  const { listResources, readObjects } = api
  api.listResources = async (...args) => {
    const table = await listResources(...args)
    if (args[1].kind !== "Pod") return table
    return {
      ...table,
      columns: ["Namespace", "Name", "Status"],
      rows: [0, 1, 2, 3].map((at) => ({
        key: uid(at),
        name: `pods-${at}`,
        namespace: "shop",
        cells: ["shop", `pods-${at}`, "Running"],
      })),
    }
  }
  api.readObjects = async (...args) =>
    args[1].kind === "Pod"
      ? {
          kind: "read",
          readAt: 1,
          table: {
            columns: [],
            truncated: false,
            rows: finished.map((object, at) => ({
              key: String(at),
              name: "",
              namespace: "shop",
              cells: [],
              object,
            })),
          },
        }
      : readObjects(...args)
  const sent: { name: string; uid: string; deletion: ObjectDeletion }[] = []
  api.deleteObject = async (_, target, deletion) => {
    sent.push({ name: target.name, uid: target.uid, deletion })
    return { kind: "done", object: {}, warnings: [] }
  }
  return { ...fake, sent }
}

const rowOf = (name: string) => {
  const row = screen.getByRole("cell", { name }).closest("tr")
  if (!row) throw new Error("no rows")
  return row
}
const selected = () =>
  screen
    .getAllByRole("row")
    .filter((row) => row.getAttribute("aria-selected") === "true")
    .map((row) => within(row).getAllByRole("cell")[1].textContent)

it("selects rows with modifier clicks and keys and deletes them one by one with the uids at selection time", async () => {
  const { api, sent } = fourPods()
  await openCluster(api)
  await waitFor(() => rowOf("pods-0"))
  fireEvent.click(rowOf("pods-0"), { ctrlKey: true })
  // Selecting does not open the detail.
  expect(screen.queryByRole("dialog")).toBeNull()
  fireEvent.click(rowOf("pods-2"), { shiftKey: true })
  expect(selected()).toEqual(["pods-0", "pods-1", "pods-2"])
  screen.getByText("3 selected")
  fireEvent.keyDown(rowOf("pods-1"), { key: "x" })
  // Auto-repeat from holding the key does not toggle again.
  fireEvent.keyDown(rowOf("pods-1"), { key: "x", repeat: true })
  expect(selected()).toEqual(["pods-0", "pods-2"])

  // Canceling keeps the selection and returns to the pressed button.
  const button = screen.getByRole("button", { name: "Delete…" })
  act(() => button.focus())
  fireEvent.click(button)
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Cancel",
    }),
  )
  await waitFor(() => expect(document.activeElement).toBe(button))
  expect(selected()).toEqual(["pods-0", "pods-2"])

  fireEvent.click(button)
  const pane = await screen.findByRole("dialog")
  within(pane).getByText("Delete 2 pods on dev?")
  const shop = within(pane).getByRole("region", { name: "shop" })
  expect(
    within(shop)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["pods-0", "pods-2"])
  await act(async () =>
    fireEvent.click(
      within(pane).getByRole("button", { name: "Delete 2 pods" }),
    ),
  )

  expect(sent.map(({ name, uid }) => [name, uid])).toEqual([
    ["pods-0", uid(0)],
    ["pods-2", uid(2)],
  ])
  // All requests are in the same batch and also delete what is under them.
  const [first, second] = sent.map(({ deletion }) => deletion)
  expect(first).toMatchObject({
    propagation: "background",
    batch: { label: "Delete 2 pods" },
  })
  expect(second.batch).toEqual(first.batch)
  await screen.findByText("Delete 2 pods: 2 of 2 done")
  expect(selected()).not.toContain("pods-2")
})

it("extends with Shift and arrows, and cancels with Escape", async () => {
  const { api } = fourPods()
  await openCluster(api)
  await waitFor(() => rowOf("pods-0"))
  const press = (name: string, key: string, shiftKey = false) =>
    fireEvent.keyDown(rowOf(name), { key, shiftKey })
  fireEvent.focus(rowOf("pods-1"))
  press("pods-1", "ArrowDown", true)
  press("pods-2", "ArrowDown", true)
  expect(selected()).toEqual(["pods-1", "pods-2", "pods-3"])
  expect(document.activeElement).toBe(rowOf("pods-3"))
  press("pods-3", "ArrowUp", true)
  expect(selected()).toEqual(["pods-1", "pods-2"])
  press("pods-2", "Escape")
  expect(screen.queryByText(/selected$/)).toBeNull()
})

it("from the Pod list ⋯, finished Pods are selected by reason and cleaned up", async () => {
  const pod = (name: string, finishedAt: string) => ({
    metadata: { uid: `uid-${name}`, name, namespace: "shop" },
    status: {
      phase: "Failed",
      reason: "Evicted",
      containerStatuses: [{ state: { terminated: { finishedAt } } }],
    },
  })
  const { api, sent } = fourPods([
    pod("old", "2020-01-01T00:00:00Z"),
    pod("new", new Date().toISOString()),
  ])
  await openCluster(api)
  await waitFor(() => rowOf("pods-0"))
  fireEvent.click(screen.getByRole("button", { name: "More" }))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Clean up finished pods…" }),
  )
  const pane = await screen.findByRole("dialog")
  await within(pane).findByText("Clean up 1 finished pod on dev?")
  within(pane).getByText("Finished within the last hour")
  await act(async () =>
    fireEvent.click(within(pane).getByRole("button", { name: "Delete 1 pod" })),
  )
  expect(sent).toMatchObject([
    {
      name: "old",
      uid: "uid-old",
      deletion: { batch: { label: "Clean up 1 finished pod" } },
    },
  ])
})
