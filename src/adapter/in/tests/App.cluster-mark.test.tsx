import {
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
  last,
  manifestText,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { emptyCluster } from "@/domain/saved-cluster"
import { DEFAULT_SETTINGS } from "@/domain/settings"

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

const KEY = { context: "dev", server: "https://dev.example.com" }
const MARK = { name: "PROD", color: "pink" } as const
const bar = () => screen.getByRole("group", { name: "Connection" })
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }))

// The text of the same row as the button (the nearest flex element including the badge). A badge
// outside the row does not pass.
const besideButton = (button: HTMLElement) =>
  button.parentElement?.closest(".flex")?.textContent

const marked = (server = KEY.server) =>
  fakeSettings(async () => ({
    ...DEFAULT_SETTINGS,
    clusters: [{ ...emptyCluster({ ...KEY, server }), mark: MARK }],
  }))

it("a connection without a Connection Details row can be marked from the name menu and shows as text on tab and row", async () => {
  const settings = fakeSettings()
  await openCluster(fakeApi().api, settings.store, undefined, {
    writable: false,
  })
  expect(within(bar()).queryByText("PROD")).toBeNull()
  fireEvent.click(within(bar()).getByRole("button", { name: "dev" }))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Connection Details…" }),
  )
  const details = within(
    await screen.findByRole("dialog", { name: "Connection Details" }),
  )
  fireEvent.change(details.getByRole("textbox", { name: "Name" }), {
    target: { value: "PROD" },
  })
  fireEvent.click(details.getByRole("button", { name: "Save mark" }))

  await waitFor(() =>
    expect(last(settings.saved).clusters).toEqual([
      { ...emptyCluster(KEY), mark: { name: "PROD", color: "blue" } },
    ]),
  )
  expect(within(screen.getByRole("tab")).getByText("PROD")).toBeTruthy()
  // While Read-only, no bar.
  expect(within(bar()).getByText("PROD")).toBeTruthy()
  expect(bar().className).not.toContain("bg-mark-")
})

it("a marked cluster gets a bar only while Writable, and marks also appear near confirmations and save buttons", async () => {
  await openCluster(fakeApi().api, marked().store)
  expect(within(bar()).getByText("PROD, writable")).toBeTruthy()
  expect(bar().className).toContain("bg-mark-pink/12")

  await openPod()
  press("Delete")
  expect(screen.getByRole("alert").textContent).toContain(
    "Delete pod pods-1 in namespace kube-system on dev [PROD]?",
  )
  press("Cancel")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const save = await screen.findByRole("button", { name: "Review and save" })
  expect(besideButton(save)).toContain("PROD")
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace("nginx:latest", "nginx:1.27") },
  })
  fireEvent.click(save)
  await screen.findByRole("button", { name: "Back to editing" })
  const confirm = screen.getByRole("button", { name: "Save" })
  expect(besideButton(confirm)).toContain("PROD")
  press("Back to editing")
  press("Revert")
  fireEvent.click(screen.getByRole("button", { name: "Close" }))

  press("New")
  const create = await screen.findByRole("button", { name: "Create" })
  expect(besideButton(create)).toContain("PROD")

  press("Writable")
  await screen.findByRole("button", { name: "Read-only" })
  expect(bar().className).not.toContain("bg-mark-")
})

it("a mark is not inherited if the API server differs, and an unmarked cluster gets no bar even when Writable", async () => {
  await openCluster(fakeApi().api, marked("https://other").store)
  expect(within(bar()).queryByText(/^PROD/)).toBeNull()
  expect(bar().className).not.toContain("bg-mark-")
  // Not silently removed: it is reported on the connection row, and pressing opens where marks are
  // set.
  press("Mark PROD is saved for another API server")
  const details = within(
    await screen.findByRole("dialog", { name: "Connection Details" }),
  )
  fireEvent.click(details.getByRole("button", { name: "Use it here" }))
  expect(await within(bar()).findByText("PROD, writable")).toBeTruthy()
  expect(within(bar()).queryByText(/is saved for another/)).toBeNull()
})

it("the mark also appears next to Review and save in the Data table", async () => {
  const { api } = fakeApi()
  const { getResource } = api
  api.getResource = async (connectionId, target) => ({
    ...((await getResource(connectionId, target)) as object),
    data: { color: "red" },
  })
  await openCluster(api, marked().store)
  press("ConfigMaps")
  fireEvent.click(await screen.findByRole("cell", { name: "configmaps-1" }))
  fireEvent.click(await screen.findByRole("button", { name: "Edit color" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Value of color" }), {
    target: { value: "changed" },
  })
  const save = screen.getByRole("button", { name: "Review and save" })
  expect(besideButton(save)).toContain("PROD")
})

it("only connections made by hand are remembered as recent", async () => {
  const settings = fakeSettings()
  await openCluster(fakeApi().api, settings.store, undefined, {
    writable: false,
  })
  const target = {
    source: { kind: "default" as const },
    context: "dev",
    fingerprint: null,
    awsProfile: null,
  }
  await waitFor(() =>
    expect(last(settings.saved).recentTargets).toEqual([target]),
  )
  cleanup()

  // A tab automatically restored from the previous start is not one the user just chose.
  const { api } = fakeApi()
  const list = api.listContexts
  api.listContexts = async (source) => {
    const found = await list(source)
    const contexts = found.contexts.map((context) => ({
      ...context,
      fingerprint: "fp",
    }))
    return { ...found, contexts }
  }
  const restored = fakeSettings(async () => ({
    ...DEFAULT_SETTINGS,
    tabs: [
      { target: { ...target, fingerprint: "fp" }, search: null, view: "list" },
    ],
  }))
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={restored.store}
    />,
  )
  await screen.findByRole("cell", { name: "pods-1" })
  for (const saved of restored.saved) expect(saved.recentTargets).toEqual([])
})
