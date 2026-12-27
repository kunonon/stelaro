import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { App } from "@/adapter/in/App"
import {
  fakeApi,
  fakeSettings,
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

const open = () => screen.getByRole("button", { name: "Open Terminal" })

// Chooses from the cluster name menu.
async function chooseFromName() {
  const bar = screen.getByRole("group", { name: "Connection" })
  fireEvent.click(within(bar).getByRole("button", { name: /^dev/ }))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Open in Terminal" }),
  )
  await screen.findByRole("button", { name: "Open Terminal" })
}

it("opens after showing the target and that Read-only does not apply, showing that it is waiting until opened", async () => {
  const { api } = fakeApi()
  const fake = fakeDesktopApi()
  let finish = () => {}
  fake.terminalOpening.wait = () =>
    new Promise<void>((resolve) => {
      finish = resolve
    })
  await openCluster(api, fakeSettings().store, fake.desktop, {
    writable: false,
  })
  await chooseFromName()
  expect(
    screen.getByText("Open a terminal (Terminal) for dev, namespace default?"),
  ).toBeTruthy()
  expect(screen.getByText(/Read-only does not apply/)).toBeTruthy()
  // Merely asking does not open.
  expect(fake.terminals).toEqual([])

  fireEvent.click(open())
  fireEvent.click(open())
  expect(screen.getByText("Opening the terminal…")).toBeTruthy()
  expect(open().getAttribute("aria-disabled")).toBe("true")
  expect(fake.terminals).toEqual([
    { connectionId: "c1", app: null, namespace: "default" },
  ])
  await act(async () => finish())
  expect(screen.queryByRole("button", { name: "Open Terminal" })).toBeNull()
})

it("if it cannot open, shows the reason and the same button retries", async () => {
  const { api } = fakeApi()
  const fake = fakeDesktopApi()
  fake.terminalOpening.wait = async () => {
    throw new Error("xterm is not installed")
  }
  await openCluster(api, fakeSettings().store, fake.desktop, {
    writable: false,
  })
  await chooseFromName()
  fireEvent.click(open())
  await screen.findByText("Could not open the terminal: xterm is not installed")
  fake.terminalOpening.wait = async () => {}
  fireEvent.click(open())
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Open Terminal" })).toBeNull(),
  )
  expect(fake.terminals).toHaveLength(2)
})

it("can also open from the tab context menu, using the namespace the list is filtered to", async () => {
  const { api } = fakeApi()
  const list = vi.spyOn(api, "listResources")
  const fake = fakeDesktopApi()
  await openCluster(api, fakeSettings().store, fake.desktop, {
    writable: false,
  })
  // Names of real namespaces are read when entering the search box.
  const search = screen.getByRole("combobox", { name: "Search resources" })
  fireEvent.focus(search)
  await screen.findByRole("listbox")
  fireEvent.change(search, {
    target: { value: "kind=Pod namespace=kube-system " },
  })
  // Waits until the list scope changes.
  await waitFor(() =>
    expect(JSON.stringify(list.mock.lastCall)).toContain("kube-system"),
  )
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  // A tab that is not connected cannot open, and the reason is shown.
  fireEvent.contextMenu(screen.getByRole("tab", { name: "New Tab" }))
  const blocked = await screen.findByRole("menuitem", {
    name: /Open in Terminal/,
  })
  expect(blocked.textContent).toContain("Connect to a cluster first.")
  expect(blocked.getAttribute("aria-disabled")).toBe("true")
  fireEvent.keyDown(blocked, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())

  // Even for an unselected tab, select it first and ask in that tab's scope.
  fireEvent.contextMenu(screen.getByRole("tab", { name: "dev" }))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Open in Terminal" }),
  )
  await screen.findByText(
    "Open a terminal (Terminal) for dev, namespace kube-system?",
  )
  expect(document.activeElement?.textContent).toBe("Cancel")
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(screen.queryByRole("button", { name: "Open Terminal" })).toBeNull()
  expect(fake.terminals).toEqual([])
})

it("opens a connection handed from a terminal on the cluster picker without connecting; later ones open in new tabs", async () => {
  const { api } = fakeApi()
  const connect = vi.spyOn(api, "connect")
  const fake = fakeDesktopApi()
  fake.launches.waiting.push({
    kubeconfig: null,
    context: "dev",
    namespace: "payments",
  })
  render(
    <App
      api={api}
      desktop={fake.desktop}
      settingsStore={fakeSettings().store}
    />,
  )
  await screen.findByText(/Opens in the namespace payments/)
  expect(screen.getAllByRole("tab", { name: "New Tab" })).toHaveLength(1)

  await act(async () =>
    fake.launches.emit([
      { kubeconfig: null, context: "none", namespace: null },
    ]),
  )
  expect(screen.getAllByRole("tab", { name: "New Tab" })).toHaveLength(2)
  await screen.findByText(/"none" given on the command line/)
  expect(connect).not.toHaveBeenCalled()
})
