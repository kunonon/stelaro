import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { RefusedError } from "@/domain/refused"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const button = (name: string | RegExp) => screen.getByRole("button", { name })
// Pressed many times, so do not search by role (slow because it searches the whole screen).
const move = (name: "Go back" | "Go forward") => {
  const found = document.querySelector(`button[aria-label^="${name}"]`)
  if (!found) throw new Error(`${name} is missing`)
  return found
}
const back = () => fireEvent.click(move("Go back"))
const forward = () => fireEvent.click(move("Go forward"))
const isDisabled = (name: "Go back" | "Go forward") =>
  move(name).getAttribute("aria-disabled") === "true"
const pane = () => screen.queryByRole("dialog")
const title = () => pane()?.querySelector("h2")?.textContent
const shownTab = () =>
  pane()?.querySelector('[role="tab"][aria-selected="true"]')?.textContent
const box = () =>
  screen.getByLabelText<HTMLInputElement>("Search resources", {
    selector: "input",
  })
const mapShown = () =>
  document.querySelector('aside [aria-current="page"]')?.textContent ===
  "Cluster Map"

async function openDeployment() {
  fireEvent.click(button("Deployments"))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  await screen.findByRole("cell", { name: /^web-1/ })
}

it("moves list, detail, Logs and map in order, then goes all the way back", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  expect(isDisabled("Go back")).toBe(true)
  expect(isDisabled("Go forward")).toBe(true)
  await openDeployment()
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  fireEvent.click(button("Close"))
  await waitFor(() => expect(pane()).toBeNull())
  fireEvent.click(button("Cluster Map"))
  expect(mapShown()).toBe(true)

  back()
  expect(mapShown()).toBe(false)
  expect(pane()).toBeNull()
  back()
  // Logs is a tab that appears after the body is read.
  await waitFor(() =>
    expect([title(), shownTab()]).toEqual(["deployments-1", "Logs"]),
  )
  back()
  expect([title(), shownTab()]).toEqual(["deployments-1", "Overview"])
  back()
  await waitFor(() => expect(pane()).toBeNull())
  expect(box().value).toBe("kind=Deployment ")
  back()
  expect(box().value).toBe("kind=Pod ")
  await screen.findByRole("cell", { name: "pods-1" })
  expect(isDisabled("Go back")).toBe(true)
  expect(isDisabled("Go forward")).toBe(false)
})

it("after going all the way back, goes forward again in the same order", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openDeployment()
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  fireEvent.click(button("Close"))
  fireEvent.click(button("Cluster Map"))
  for (let count = 0; count < 5; count += 1) back()
  expect(box().value).toBe("kind=Pod ")
  expect(isDisabled("Go back")).toBe(true)

  forward()
  expect(box().value).toBe("kind=Deployment ")
  forward()
  expect([title(), shownTab()]).toEqual(["deployments-1", "Overview"])
  forward()
  await waitFor(() => expect(shownTab()).toBe("Logs"))
  forward()
  await waitFor(() => expect(pane()).toBeNull())
  forward()
  expect(mapShown()).toBe(true)
  expect(isDisabled("Go forward")).toBe(true)
})

it("switching tabs where you traced to, the heading's Back returns to the original detail at once, on its tab", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openDeployment()
  fireEvent.click(screen.getByRole("cell", { name: /^web-1/ }))
  await waitFor(() => expect(title()).toBe("web-1"))
  fireEvent.click(await screen.findByRole("tab", { name: "Events" }))
  fireEvent.click(button("Back to Deployment/deployments-1"))
  expect([title(), shownTab()]).toEqual(["deployments-1", "Overview"])
  expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull()
  // The heading's Back moves the same history, so forward returns to where it was.
  forward()
  expect([title(), shownTab()]).toEqual(["web-1", "Overview"])
})

it("going back after closing the pane shows where you were reading when you left", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openDeployment()
  fireEvent.click(screen.getByRole("tab", { name: "Events" }))
  const panel = () =>
    pane()?.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')
  const read = panel()
  if (read) read.scrollTop = 40
  fireEvent.click(button("Close"))
  await waitFor(() => expect(pane()).toBeNull())
  back()
  await waitFor(() => expect(shownTab()).toBe("Events"))
  expect(panel()).not.toBe(read)
  await waitFor(() => expect(panel()?.scrollTop).toBe(40))
})

it("moving to another place after going back discards the forward side", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(button("Deployments"))
  await screen.findByRole("cell", { name: "deployments-1" })
  back()
  expect(isDisabled("Go forward")).toBe(false)
  fireEvent.click(button("Services"))
  expect(isDisabled("Go forward")).toBe(true)
  back()
  expect(box().value).toBe("kind=Pod ")
})

it("moving to and from Logs keeps contents and the edited body, asking only when leaving", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openDeployment()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const editor = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" })
  await waitFor(() => expect(editor().value).not.toBe(""))
  fireEvent.change(editor(), { target: { value: "edited: true" } })
  back()
  expect(shownTab()).toBe("Overview")
  forward()
  expect(shownTab()).toBe("YAML")
  expect(editor().value).toBe("edited: true")
  back()
  // Returning to the list discards the edits.
  back()
  expect(title()).toBe("deployments-1")
  fireEvent.click(button("Keep editing"))
  expect(title()).toBe("deployments-1")
  expect(isDisabled("Go forward")).toBe(false)
  back()
  fireEvent.click(button(/^Discard/))
  await waitFor(() => expect(pane()).toBeNull())
  expect(box().value).toBe("kind=Deployment ")
})

it("if the resource returned to no longer exists, shows the list, reports it and removes it from history", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openDeployment()
  fireEvent.click(button("Close"))
  await waitFor(() => expect(pane()).toBeNull())
  fireEvent.click(button("Services"))
  await screen.findByRole("cell", { name: "services-1" })
  api.getResource = async () => {
    throw new RefusedError(404, 'deployments.apps "deployments-1" not found')
  }
  back()
  back()
  await screen.findByText(
    /^Deployment deployments-1 in namespace .* was not found\. It may have been deleted\.$/,
  )
  await waitFor(() => expect(pane()).toBeNull())
  expect(box().value).toBe("kind=Deployment ")
  back()
  expect(box().value).toBe("kind=Pod ")
  forward()
  expect(box().value).toBe("kind=Deployment ")
  forward()
  expect(box().value).toBe("kind=Service ")
  expect(screen.queryByText(/was not found\./)).toBeNull()
})

it("the not-found notice disappears even when moving to another screen with the same search", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openDeployment()
  fireEvent.click(button("Close"))
  await waitFor(() => expect(pane()).toBeNull())
  api.getResource = async () => {
    throw new RefusedError(404, "not found")
  }
  back()
  await screen.findByText(/was not found\./)
  await waitFor(() => expect(pane()).toBeNull())
  fireEvent.click(button("Cluster Map"))
  expect(screen.queryByText(/was not found\./)).toBeNull()
})

it("works with Alt+Left/Right and the mouse back button", async () => {
  const { api } = fakeApi()
  await openCluster(api, undefined, fakeDesktopApi({ os: "linux" }).desktop)
  fireEvent.click(button("Deployments"))
  await screen.findByRole("cell", { name: "deployments-1" })
  await act(async () => {})
  fireEvent.keyDown(document.body, { key: "ArrowLeft", altKey: true })
  expect(box().value).toBe("kind=Pod ")
  fireEvent.keyDown(document.body, { key: "ArrowRight", altKey: true })
  expect(box().value).toBe("kind=Deployment ")
  // The press is canceled too, so the WebView history does not move.
  expect(fireEvent.mouseDown(document.body, { button: 3 })).toBe(false)
  expect(fireEvent.mouseUp(document.body, { button: 3 })).toBe(false)
  expect(box().value).toBe("kind=Pod ")
  fireEvent.mouseUp(document.body, { button: 4 })
  expect(box().value).toBe("kind=Deployment ")
})

it("commands with tokens are left in neither history nor button names", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(button("Deployments"))
  await screen.findByRole("cell", { name: "deployments-1" })
  fireEvent.change(box(), { target: { value: "--token abc123" } })
  fireEvent.click(button("Cluster Map"))
  expect(
    screen.getByRole("group", { name: "Connection" }).outerHTML,
  ).not.toContain("abc123")
  back()
  expect(mapShown()).toBe(false)
  expect(box().value).toBe("kind=Deployment ")
})

it("returning to a detail opened from search results keeps the previous position and count while re-searching", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.change(box(), { target: { value: "s-1" } })
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  await waitFor(() => expect(title()).toBe("deployments-1"))
  const place = () =>
    pane()?.textContent?.match(/\d+ of \d+|Not in list, \d+ left/)?.[0]
  await waitFor(() => expect(place()).toMatch(/^\d+ of \d+$/))
  await waitFor(() => expect(screen.queryByText(/^Searching/)).toBeNull())
  const before = place()

  fireEvent.click(screen.getByRole("button", { name: "Secrets", hidden: true }))
  await waitFor(() => expect(box().value).toBe("kind=Secret s-1"))
  // Hold the response of the re-search.
  api.listResources = () => new Promise(() => {})
  back()
  await waitFor(() => expect(title()).toBe("deployments-1"))
  await act(async () => {})
  expect(place()).toBe(before)
})
