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
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { RefusedError } from "@/domain/refused"
import type { ResourceTable } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const box = () => screen.getByRole("dialog", { name: "Go To" })
const input = () => within(box()).getByRole("combobox")
const type = (value: string) => fireEvent.change(input(), { target: { value } })
const enter = () => fireEvent.keyDown(input(), { key: "Enter" })
const options = () =>
  within(box())
    .queryAllByRole("option")
    .map(({ textContent }) => textContent)
const closed = () => screen.queryByRole("dialog", { name: "Go To" }) === null

async function openGoTo(api: ClusterApi) {
  await openCluster(api, undefined, fakeDesktopApi({ os: "linux" }).desktop)
  await act(async () => {})
  show()
}
const show = (target: Element = document.body) =>
  fireEvent.keyDown(target, {
    key: "P",
    code: "KeyP",
    ctrlKey: true,
    shiftKey: true,
  })

it("reads nothing until the kind is determined, reads only once, and Enter opens up to that tab", async () => {
  const { api, listed } = fakeApi()
  await openGoTo(api)
  expect(document.activeElement).toBe(input())
  const before = listed.length
  type("deploy")
  await act(async () => {})
  expect(listed).toHaveLength(before)
  type("deploy 1 l")
  type("deploy 1 logs")
  await waitFor(() => expect(options()[0]).toContain("opens Logs"))
  expect(listed.slice(before)).toEqual(["c1:deployments"])
  enter()
  expect(closed()).toBe(true)
  const pane = await screen.findByRole("dialog")
  expect(pane.querySelector("h2")?.textContent).toBe("deployments-1")
  expect(
    pane.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
  ).toBe("Logs")
  // It can be opened with the detail still open, and Escape does not close the detail behind.
  show(pane)
  fireEvent.keyDown(input(), { key: "Escape" })
  expect(closed()).toBe(true)
  expect(screen.getByRole("dialog")).toBe(pane)
  // From the destination too, history goes back.
  fireEvent.click(screen.getByRole("button", { name: /^Go back/ }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

it("shows reading until it arrives, Enter picks no partial candidate, and arrows can move to a pointed list", async () => {
  const { api } = fakeApi()
  await openGoTo(api)
  let finish = (_table: ResourceTable) => {}
  let asked = 0
  api.listResources = () => {
    asked += 1
    return new Promise((resolve) => {
      finish = resolve
    })
  }
  type("svc web")
  // Shown before the request is sent.
  expect(within(box()).getByText("Reading Services…")).toBeTruthy()
  await waitFor(() => expect(asked).toBe(1))
  type("svc web-")
  enter()
  expect(closed()).toBe(false)
  expect(within(box()).queryByText(/No Services match/)).toBeNull()
  await act(async () =>
    finish({
      columns: ["Name"],
      truncated: false,
      rows: [{ key: "a", name: "web-a", namespace: "shop", cells: ["web-a"] }],
    }),
  )
  expect(asked).toBe(1)
  expect(options()[0]).toBe("Service web-ain shop")
  fireEvent.keyDown(input(), { key: "ArrowDown" })
  enter()
  expect(closed()).toBe(true)
  await waitFor(() =>
    expect(screen.getByDisplayValue("kind=Service web-")).toBeTruthy(),
  )
})

it("if it cannot be read, shows the reason and Retry reads again", async () => {
  const { api } = fakeApi()
  await openGoTo(api)
  const { listResources } = api
  api.listResources = async () => {
    throw new RefusedError(500, "etcd is down")
  }
  type("svc 1")
  const alert = await within(box()).findByRole("alert")
  expect(alert.textContent).toBe("Could not read Services: etcd is down")
  api.listResources = listResources
  const retry = within(box()).getByRole("button", { name: "Retry" })
  retry.focus()
  fireEvent.click(retry)
  expect(within(box()).getByText("Reading Services…")).toBeTruthy()
  expect(document.activeElement).toBe(input())
  await waitFor(() => expect(options()[0]).toContain("services-1"))
})

it("if there are unsaved edits, asks before moving", async () => {
  const { api } = fakeApi()
  await openGoTo(api)
  type("deploy 1 yaml")
  await waitFor(() => expect(options()[0]).toContain("opens YAML"))
  enter()
  const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Manifest",
  })
  await waitFor(() => expect(editor.value).not.toBe(""))
  fireEvent.change(editor, { target: { value: "edited: true" } })
  show(editor)
  type("map")
  enter()
  expect(screen.getByRole("dialog").querySelector("h2")?.textContent).toBe(
    "deployments-1",
  )
  fireEvent.click(screen.getByRole("button", { name: /^Discard/ }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(
    screen
      .getByRole("button", { name: "Cluster Map" })
      .getAttribute("aria-current"),
  ).toBe("page")
})
