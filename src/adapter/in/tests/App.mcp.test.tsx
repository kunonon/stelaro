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
  fakeSettings,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type { McpServer } from "@/domain/mcp"
import type { Operation } from "@/domain/operation"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const TOKEN = "mark-token"
const SERVER = { id: 4, url: "http://127.0.0.1:49200/mcp", token: TOKEN }

// A fake port whose responses can be held.
function held<T>() {
  const waiting: { resolve: (value: T) => void; reject: (e: Error) => void }[] =
    []
  return {
    waiting,
    call: () =>
      new Promise<T>((resolve, reject) => waiting.push({ resolve, reject })),
  }
}

async function openTool(label = "Start MCP Server…") {
  const name = within(
    screen.getByRole("group", { name: "Connection" }),
  ).getByRole("button", { name: "dev" })
  name.focus()
  fireEvent.click(name)
  fireEvent.click(await screen.findByRole("menuitem", { name: label }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await act(async () => {})
  return within(screen.getByRole("dialog"))
}
const agree = () => fireEvent.click(screen.getByLabelText(/^I understand/))
const disabled = (button: HTMLElement) =>
  button.getAttribute("aria-disabled") === "true"

const read = (id: number, extra: Partial<Operation> = {}): Operation => ({
  id,
  kind: "api",
  context: "dev",
  connectionId: "c1",
  purpose: "mcp",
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
  target: "https://dev.example.com/api/v1/namespaces/shop/secrets",
  startedAt: Date.now(),
  durationMs: 1,
  status: 200,
  auditId: null,
  answeredAt: null,
  bytes: 10,
  error: null,
  cancelled: false,
  unsent: false,
  expected: null,
  warnings: [],
  stream: false,
  ...extra,
})

it("starts after consent, never writes as done before start or stop completes, and does not send twice", async () => {
  const { api, operations } = fakeApi()
  const starting = held<McpServer>()
  const stopping = held<void>()
  const start = vi
    .spyOn(api, "startMcpServer")
    .mockImplementation(starting.call)
  const stop = vi.spyOn(api, "stopMcpServer").mockImplementation(stopping.call)
  const { desktop, clipboard } = fakeDesktopApi()
  await openCluster(api, fakeSettings().store, desktop, { writable: false })
  const pane = await openTool()

  // Cannot start without reading it. By default, logs and values are not handed over.
  const button = pane.getByRole("button", { name: "Start" })
  expect(disabled(button)).toBe(true)
  fireEvent.submit(button.closest("form") as HTMLFormElement)
  expect(start).not.toHaveBeenCalled()
  agree()
  fireEvent.click(pane.getByLabelText("Pod logs"))
  button.focus()
  fireEvent.click(button)
  fireEvent.click(button)
  await pane.findByText("Starting the server…")
  fireEvent.submit(button.closest("form") as HTMLFormElement)
  expect(start.mock.calls).toEqual([["c1", { logs: true, values: false }]])
  expect(disabled(button)).toBe(true)
  expect(pane.getByText("The MCP server for dev is not running.")).toBeTruthy()
  expect(screen.queryByRole("button", { name: "1 MCP server" })).toBeNull()

  await act(async () => starting.waiting[0].resolve(SERVER))
  // The pressed button disappears, so move focus to the status line.
  const status = pane.getByText("The MCP server for dev is running.")
  expect(document.activeElement).toBe(status)
  expect(pane.queryByText("Starting the server…")).toBeNull()
  // After stopping, another program may listen on the same number.
  expect(
    pane.getByText(/remove this configuration from the AI tool/),
  ).toBeTruthy()
  // The token is not shown on screen; it can only be copied.
  expect(document.body.textContent).not.toContain(TOKEN)
  fireEvent.click(
    pane.getByRole("button", { name: "Copy configuration with token" }),
  )
  await waitFor(() => expect(clipboard.text).toContain(`Bearer ${TOKEN}`))

  // From the status bar you can trace to the Operation Log to see what was read.
  fireEvent.click(screen.getByRole("button", { name: "1 MCP server" }))
  const list = within(
    await screen.findByRole("dialog", { name: "MCP servers" }),
  )
  expect(list.getByText("Nothing read yet")).toBeTruthy()
  act(() =>
    operations.emit([
      // Reads by another connection and reads by this app are not counted.
      read(1),
      read(2, { connectionId: "c9" }),
      read(3, { purpose: null }),
    ]),
  )
  fireEvent.click(
    list.getByRole("button", { name: "Last read: secrets in shop" }),
  )
  expect((await screen.findAllByText("MCP read")).length).toBeGreaterThan(0)

  const halt = pane.getByRole("button", { name: "Stop", hidden: true })
  halt.focus()
  fireEvent.click(halt)
  fireEvent.click(halt)
  await pane.findByText("Stopping the server…")
  expect(stop.mock.calls).toEqual([[4]])
  expect(pane.getByText("The MCP server for dev is running.")).toBeTruthy()
  await act(async () => stopping.waiting[0].resolve())
  expect(document.activeElement).toBe(
    pane.getByText("The MCP server for dev is not running."),
  )
  expect(screen.queryByRole("button", { name: "1 MCP server" })).toBeNull()
})

it("shows why it could not start and the same button retries", async () => {
  const { api } = fakeApi()
  const starting = held<McpServer>()
  vi.spyOn(api, "startMcpServer").mockImplementation(starting.call)
  await openCluster(api, undefined, undefined, { writable: false })
  const pane = await openTool()
  agree()
  const button = pane.getByRole("button", { name: "Start" })
  fireEvent.click(button)
  await act(async () => starting.waiting[0].reject(new Error("no free port")))
  expect(pane.getByRole("alert").textContent).toBe(
    "Could not start the server: No free port",
  )
  expect(disabled(button)).toBe(false)
  fireEvent.click(button)
  expect(pane.queryByRole("alert")).toBeNull()
  await act(async () => starting.waiting[1].resolve(SERVER))
  expect(pane.getByText("The MCP server for dev is running.")).toBeTruthy()
})

it("closing the tab removes the status bar mark too", async () => {
  const { api } = fakeApi()
  await openCluster(api, undefined, undefined, { writable: false })
  const pane = await openTool()
  agree()
  await act(async () =>
    fireEvent.click(pane.getByRole("button", { name: "Start" })),
  )
  expect(screen.getByRole("button", { name: "1 MCP server" })).toBeTruthy()
  await act(async () =>
    fireEvent.click(
      screen.getByRole("button", { name: /^Close dev/, hidden: true }),
    ),
  )
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "1 MCP server" })).toBeNull(),
  )
})
