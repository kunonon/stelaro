import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { ConnectionMenuContext } from "@/adapter/in/hooks/useConnectionMenu"
import {
  fakeApi,
  manifestText,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

// Registers two tools that can hold drafts in the connection name menu, to check the path from
// entry to pane.
vi.mock("@/adapter/in/hooks/useConnectionMenu", async () => {
  const { RESOURCE_KINDS } = await import("@/domain/resource")
  return {
    useConnectionMenu: (
      _api: unknown,
      _desktop: unknown,
      { openTool }: ConnectionMenuContext,
    ) => ({
      entries: ["ConfigMap", "Secret"].map((kind) => ({
        id: kind,
        label: `Tool ${kind}`,
        select: () => {
          const resource = RESOURCE_KINDS.find((item) => item.kind === kind)
          if (resource) openTool({ kind: "create", resource })
        },
      })),
      details: [],
      identity: { note: "", error: "", loading: false, onRetry: () => {} },
      open: false,
      onOpenChange: () => {},
      onCopy: async () => {},
    }),
  }
})

afterEach(cleanup)

const button = (name: string) => screen.getByRole("button", { name })
const connection = () => screen.getByRole("group", { name: "Connection" })
const manifest = () => screen.getByRole("textbox", { name: "Manifest" })
const write = (text = "draft") =>
  fireEvent.change(manifest(), { target: { value: text } })
const NEW_CONFIG_MAP = [
  "apiVersion: v1",
  "kind: ConfigMap",
  "metadata:",
  "  name: made",
  "  namespace: default",
  "",
].join("\n")
// Titles of the shown panes (including the detail pane behind).
const panes = () =>
  screen
    .queryAllByRole("dialog")
    .map((pane) => within(pane).getAllByRole("heading")[0].textContent)

// Opens a tool from the connection name menu. The item takes effect after the menu has closed, so
// wait until then.
async function openTool(kind: string) {
  const name = within(connection()).getByRole("button", { name: /^dev/ })
  name.focus()
  fireEvent.click(name)
  fireEvent.click(await screen.findByRole("menuitem", { name: `Tool ${kind}` }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await act(async () => {})
}

it("opening another tool with a draft asks before replacing", async () => {
  await openCluster(fakeApi().api)
  await openTool("ConfigMap")
  expect(panes()).toEqual(["New ConfigMap"])
  write()

  await openTool("Secret")
  const question = screen.getByRole("alert")
  expect(question.textContent).toContain("Discard unsaved changes?")
  fireEvent.click(
    within(question).getByRole("button", { name: "Keep editing" }),
  )
  expect(panes()).toEqual(["New ConfigMap"])
  expect(manifestText()).toBe("draft")

  await openTool("Secret")
  fireEvent.click(button("Discard"))
  expect(panes()).toEqual(["New Secret"])
  expect(manifestText()).toContain("kind: Secret")
  // The pressed element disappears, so move focus to the new tool's title.
  expect(document.activeElement?.textContent).toBe("New Secret")
})

it("without a draft, replaces without asking and focuses the new tool; reselecting the same tool keeps the draft", async () => {
  await openCluster(fakeApi().api)
  await openTool("ConfigMap")
  await openTool("Secret")
  expect(screen.queryByRole("alert")).toBeNull()
  expect(panes()).toEqual(["New Secret"])
  expect(document.activeElement?.textContent).toBe("New Secret")

  write()
  await openTool("Secret")
  expect(screen.queryByRole("alert")).toBeNull()
  expect(manifestText()).toBe("draft")
})

it("with a draft, asks for any of ×, Escape or closing the tab", async () => {
  await openCluster(fakeApi().api)
  await openTool("ConfigMap")
  write()
  const discard = () => screen.queryByText("Discard unsaved changes?")
  const pane = screen.getByRole("dialog")

  fireEvent.click(within(pane).getByRole("button", { name: "Close" }))
  expect(discard()).toBeTruthy()
  fireEvent.click(button("Keep editing"))
  fireEvent.keyDown(manifest(), { key: "Escape" })
  expect(discard()).toBeTruthy()
  fireEvent.click(button("Keep editing"))
  expect(discard()).toBeNull()

  fireEvent.click(button("Close dev"))
  expect(screen.getByRole("alert").textContent).toContain(
    'Close the tab "dev"? This discards unsaved changes.',
  )
  fireEvent.click(button("Keep open"))

  // After asking and discarding, close; reopening shows no previous draft.
  fireEvent.click(within(pane).getByRole("button", { name: "Close" }))
  fireEvent.click(button("Discard"))
  await waitFor(() => expect(panes()).toEqual([]))
  await openTool("ConfigMap")
  expect(manifestText()).toContain("kind: ConfigMap")
})

it("if the draft is reverted while asking, withdraws the question", async () => {
  await openCluster(fakeApi().api)
  await openTool("ConfigMap")
  const template = manifestText()
  write()
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }),
  )
  expect(screen.getByText("Discard unsaved changes?")).toBeTruthy()
  write(template)
  expect(screen.queryByText("Discard unsaved changes?")).toBeNull()
  expect(panes()).toEqual(["New ConfigMap"])
})

it("a tool opened over the detail pane keeps the pane's edits, and Escape closes only the tool on top", async () => {
  await openCluster(fakeApi().api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const edited = `${manifestText()}# edited\n`
  write(edited)

  await openTool("ConfigMap")
  expect(screen.queryByRole("alert")).toBeNull()
  expect(panes()).toEqual(["pods-1", "New ConfigMap"])
  const [detail, tool] = screen.getAllByRole("dialog")
  // The detail pane behind cannot be entered with Tab.
  expect(detail.hasAttribute("inert")).toBe(true)
  expect(tool.hasAttribute("inert")).toBe(false)

  // Escape with focus nowhere has no effect on the detail pane either.
  ;(document.activeElement as HTMLElement).blur()
  fireEvent.keyDown(document.body, { key: "Escape" })
  await waitFor(() => expect(panes()).toEqual(["pods-1"]))
  expect(screen.queryByRole("alert")).toBeNull()
  expect(detail.hasAttribute("inert")).toBe(false)
  expect(manifestText()).toBe(edited)
})

it("creating with a tool over the detail pane keeps its edits and puts creation warnings in its result row", async () => {
  const { api, applied } = fakeApi()
  const apply = api.applyManifest
  api.applyManifest = async (...args) => {
    const outcome = await apply(...args)
    return outcome.kind === "done"
      ? { ...outcome, warnings: ["old field"] }
      : outcome
  }
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const edited = `${manifestText()}# edited\n`
  write(edited)

  await openTool("ConfigMap")
  // The detail pane below also has a Manifest field.
  const tool = within(screen.getAllByRole("dialog")[1])
  fireEvent.change(tool.getByRole("textbox", { name: "Manifest" }), {
    target: { value: NEW_CONFIG_MAP },
  })
  fireEvent.click(tool.getByRole("button", { name: "Create" }))
  await waitFor(() => expect(panes()).toEqual(["pods-1"]))
  expect(applied).toHaveLength(1)
  expect(screen.queryByRole("alert")).toBeNull()
  expect(manifestText()).toBe(edited)
  // The open one is another resource, so tell by the kind and name of what was created.
  expect(
    screen.getByText(/^Created ConfigMap made in default with 1 warning/)
      .textContent,
  ).toContain("old field")
})

it("creating with a tool over the map re-reads the map and opens the created object in the detail pane", async () => {
  const { api } = fakeApi()
  const clusterMap = vi.spyOn(api, "clusterMap")
  await openCluster(api)
  fireEvent.click(button("Cluster Map"))
  await screen.findByRole("group", { name: "Namespace shop" })
  const before = clusterMap.mock.calls.length

  await openTool("ConfigMap")
  write(NEW_CONFIG_MAP)
  fireEvent.click(button("Create"))
  await waitFor(() => expect(panes()).toEqual(["made"]))
  await waitFor(() =>
    expect(clusterMap.mock.calls.length).toBeGreaterThan(before),
  )
})

it("tools open in the selected tab", async () => {
  await openCluster(fakeApi().api)
  await openTool("ConfigMap")
  write()
  fireEvent.click(button("New Tab"))
  await screen.findByDisplayValue("dev")
  fireEvent.click(button("Connect"))
  await waitFor(() => expect(connection().textContent).toMatch(/^dev/))
  await openTool("Secret")
  // Do not ask about the previous tab's draft.
  expect(screen.queryByRole("alert")).toBeNull()
  expect(screen.getByRole("heading", { name: "New Secret" }).textContent).toBe(
    "New Secret",
  )
})

it("focus right after opening is on the title, not ×, and one Escape closes it", async () => {
  await openCluster(fakeApi().api)
  await openTool("ConfigMap")
  await waitFor(() =>
    expect(document.activeElement?.textContent).toBe("New ConfigMap"),
  )
  expect(screen.queryByRole("tooltip")).toBeNull()

  fireEvent.keyDown(document.activeElement as Element, { key: "Escape" })
  await waitFor(() => expect(panes()).toEqual([]))
})
