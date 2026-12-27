import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  fakeApi,
  fakeSettings,
  last,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const tabNames = () =>
  screen.getAllByRole("tab", { hidden: true }).map((tab) => tab.textContent)
// Contents tied to tabs in the tab bar (not counting tab contents inside ResourceDetail).
const panels = () =>
  screen
    .getAllByRole("tabpanel", { hidden: true })
    .filter((panel) =>
      document
        .getElementById(panel.getAttribute("aria-labelledby") ?? "")
        ?.hasAttribute("data-tab-id"),
    )

it("reordering via menu keeps contents as the same unmoved DOM elements, tied to their tabs, and saves the order", async () => {
  const { api } = fakeApi()
  const { desktop, menu } = fakeDesktopApi()
  const store = fakeSettings()
  await openCluster(api, store.store, desktop)
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByRole("heading", { name: "Select a cluster" })
  const before = panels()
  expect(before).toHaveLength(2)

  act(() => menu.emit("moveTabLeft"))
  // Base UI reorders the tab order after observing DOM changes.
  await act(async () => {})

  expect(tabNames()).toEqual(["New Tab", "dev"])
  const after = panels()
  // The same elements are in the same DOM order (panels() returns in DOM order).
  expect(after).toHaveLength(before.length)
  after.forEach((panel, index) => {
    expect(panel).toBe(before[index])
  })
  for (const panel of after) {
    const tab = document.getElementById(
      panel.getAttribute("aria-labelledby") ?? "",
    )
    expect(tab?.getAttribute("aria-controls")).toBe(panel.id)
  }
  // The selected tab stays selected.
  expect(
    screen.getByRole("tab", { name: "New Tab" }).getAttribute("aria-selected"),
  ).toBe("true")
  // The list remains (contents were not recreated).
  fireEvent.click(screen.getByRole("tab", { name: "dev" }))
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()

  await waitFor(
    () =>
      expect(last(store.saved)?.tabs.map((tab) => tab.target?.context)).toEqual(
        [undefined, "dev"],
      ),
    { timeout: 3000 },
  )
})

it("after reordering, arrow keys move between tabs in visual order", async () => {
  const { api } = fakeApi()
  const { desktop, menu } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByRole("heading", { name: "Select a cluster" })
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await waitFor(() => expect(tabNames()).toHaveLength(3))

  // Move the third one left. In the old order the right neighbor of dev was the second; in the new
  // order it is the third.
  const [, second, third] = screen.getAllByRole("tab")
  act(() => menu.emit("moveTabLeft"))
  await act(async () => {})
  expect(screen.getAllByRole("tab")).toEqual([
    screen.getByRole("tab", { name: "dev" }),
    third,
    second,
  ])

  const dev = screen.getByRole("tab", { name: "dev" })
  // jsdom's focus() does not emit focusin, so send it so that React's onFocus (Base UI's current
  // position) receives it.
  dev.focus()
  fireEvent.focusIn(dev)
  await act(async () => {
    fireEvent.keyDown(dev, { key: "ArrowRight" })
  })
  expect(document.activeElement).toBe(third)
})
