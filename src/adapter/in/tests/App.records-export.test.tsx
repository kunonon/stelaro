import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  chooseAction,
  fakeApi,
  fakeSettings,
  nextFrame,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type { Operation } from "@/domain/operation"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

beforeEach(() => vi.stubEnv("TZ", "UTC"))
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

const operation = (id: number, extra: Partial<Operation> = {}): Operation => ({
  id,
  kind: "api",
  context: "dev",
  connectionId: "c1",
  purpose: null,
  request: null,
  batch: null,
  action: "GET",
  target: `https://k3s:6443/api/v1/pods?limit=${id}`,
  startedAt: Date.UTC(2026, 11, 23, 5, 3, id),
  durationMs: 5,
  status: 200,
  auditId: null,
  answeredAt: Date.UTC(2026, 11, 23, 5, 3, id),
  bytes: 0,
  error: null,
  cancelled: false,
  unsent: false,
  expected: null,
  warnings: [],
  stream: false,
  ...extra,
})

const saved = (id: number, extra: Partial<Operation> = {}) =>
  operation(id, {
    purpose: "save",
    action: "PUT",
    request: {
      verb: "update",
      group: "",
      version: "v1",
      resource: "pods",
      namespace: "kube-system",
      name: "pods-1",
      subresource: null,
    },
    ...extra,
  })

const EVENT = {
  key: "e1",
  name: "e1",
  namespace: "kube-system",
  cells: ["Warning", "BackOff", "pod/pods-1", "Bearer abcdefghijklmnop"],
  object: { lastTimestamp: "2026-12-23T05:00:00Z", count: 3 },
}

// Adds environment variables and a once-restarted container to the Pod body.
function richApi() {
  const fake = fakeApi()
  const { api } = fake
  const base = api.getResource
  api.getResource = async (connectionId, target) => {
    const object = (await base(connectionId, target)) as Record<string, unknown>
    return target.kind.kind !== "Pod"
      ? object
      : {
          ...object,
          spec: {
            nodeName: "n1",
            containers: [
              { name: "app", env: [{ name: "MODE", value: "inline-value" }] },
              { name: "side" },
            ],
          },
          status: {
            phase: "Running",
            containerStatuses: [
              {
                name: "app",
                restartCount: 1,
                state: { running: {} },
                lastState: { terminated: { exitCode: 1 } },
              },
              { name: "side", restartCount: 0, state: { running: {} } },
            ],
          },
        }
  }
  api.readObject = async (connectionId, target) => ({
    kind: "read",
    readAt: Date.UTC(2026, 11, 23, 5, 3, 12),
    object: await api.getResource(connectionId, target),
  })
  api.readObjects = async (_connectionId, kind) => ({
    kind: "read",
    readAt: Date.now(),
    table: {
      columns: ["Type", "Reason", "Object", "Message"],
      rows: kind.kind === "Event" ? [EVENT] : [],
      truncated: false,
    },
  })
  return fake
}

const summary = () =>
  screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Summary" })

it("Logs interleave changes made from this app; pressing one opens Operation Log at that request; no new sub", async () => {
  const { api, logs, operations } = fakeApi()
  const watch = vi.spyOn(api, "watchOperations")
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  await waitFor(() => expect(logs.byPod.size).toBeGreaterThan(0))
  act(() => {
    logs.emit({
      kind: "lines",
      lines: [
        { time: "2026-12-23T05:03:01.000000000Z", text: "before" },
        { time: "2026-12-23T05:03:09.000000000Z", text: "after" },
      ],
    })
    operations.emit([
      operation(1),
      saved(5),
      // Rejected changes are not shown.
      saved(6, { status: 409 }),
    ])
  })
  await nextFrame()
  const log = screen.getByRole("log")
  await waitFor(() =>
    expect(log.textContent).toMatch(
      /before.*── Saved from this app at 2026-12-23 05:03:05\.000 \+00:00 ──.*after/s,
    ),
  )
  expect(log.textContent?.match(/from this app/g)).toHaveLength(1)

  fireEvent.click(
    within(log).getByRole("button", { name: "Show in Operation Log" }),
  )
  const dock = await screen.findByRole("region", { name: "Operation Log" })
  const selected = await within(dock).findByRole("region", {
    name: "Selected operation",
  })
  await waitFor(() => expect(selected.textContent).toContain("limit=5"))
  expect(watch).toHaveBeenCalledTimes(1)
  expect(document.activeElement?.closest('[aria-label="Operation Log"]')).toBe(
    dock,
  )
  // After closing and reopening with the button, it does not move to that row.
  const toggle = screen.getAllByRole("button", { name: "Operation Log" })[0]
  fireEvent.click(
    within(dock).getByRole("button", { name: "Close Operation Log" }),
  )
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Operation Log" })).toBeNull(),
  )
  toggle.focus()
  fireEvent.click(toggle)
  await screen.findByRole("region", { name: "Operation Log" })
  await act(async () => {})
  expect(document.activeElement).toBe(toggle)

  // Can be hidden with the display option.
  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  fireEvent.click(await screen.findByLabelText("Changes from this app"))
  await waitFor(() => expect(log.textContent).not.toContain("from this app"))
})

it("opens and shows the summary screen, adds YAML and logs, copies the edited text, and asks before leaving", async () => {
  const { api } = richApi()
  const { desktop, clipboard } = fakeDesktopApi()
  await openCluster(api, fakeSettings().store, desktop)
  await openPod()
  await chooseAction("Copy summary…")
  const text = await summary()
  expect(text.value).toContain("## Pod/pods-1 in kube-system")
  expect(text.value).toContain("Read at: 2026-12-23 05:03:12.000 +00:00")
  expect(text.value).toContain(
    "| BackOff | pod/pods-1 | 3 | Bearer \\<hidden> |",
  )
  expect(text.value).not.toContain("### YAML")
  expect(screen.getByText(/1 value hidden as <hidden>/)).toBeTruthy()

  fireEvent.click(screen.getByRole("checkbox", { name: "YAML" }))
  fireEvent.click(screen.getByLabelText("Last 100 log lines of each container"))
  await waitFor(async () =>
    expect((await summary()).value).toContain("app log"),
  )
  expect((await summary()).value).toContain("inline-value")

  fireEvent.change(await summary(), { target: { value: "short" } })
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "YAML" }).disabled,
  ).toBe(true)
  fireEvent.click(screen.getByRole("button", { name: "Copy as Markdown" }))
  await waitFor(() => expect(clipboard.text).toBe("short"))
  fireEvent.click(screen.getByRole("button", { name: /^Back to Pod/ }))
  expect(screen.getByRole("alert").textContent).toMatch(/unsaved/i)
})

it("shows old body and reason if re-read fails, or that the Pod was replaced; Read again keeps focus", async () => {
  const { api } = richApi()
  await openCluster(api)
  await openPod()
  await chooseAction("Copy summary…")
  await summary()
  expect(screen.queryByRole("alert")).toBeNull()
  const first = api.readObject
  api.readObject = async () => ({
    kind: "refused",
    code: 404,
    error: "pods not found",
    retryable: false,
  })
  const again = screen.getByRole("button", { name: "Read again" })
  again.focus()
  fireEvent.click(again)
  expect(document.activeElement).toBe(again)
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Could not read again, so this shows what was read at 2026-12-23 05:03:12.000 +00:00: pods not found",
  )
  expect((await summary()).value).toContain("## Pod/pods-1")
  expect(document.activeElement).toBe(again)

  api.readObject = async (...args) => {
    const read = await first(...args)
    if (read.kind === "refused") return read
    const object = read.object as { metadata: object }
    return {
      ...read,
      object: { ...object, metadata: { ...object.metadata, uid: "new" } },
    }
  }
  fireEvent.click(again)
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toMatch(
      /^Pod\/pods-1 was replaced by another Pod with the same name\./,
    ),
  )
})

it("moves from the Kill question to the evidence screen and writes YAML, events and logs to the chosen folder", async () => {
  const { api, transfers, deleted } = richApi()
  const { desktop, picked, revealed } = fakeDesktopApi()
  picked.folder = "/home/me"
  await openCluster(api, fakeSettings().store, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("button", { name: "Kill" }))
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", {
      name: "Save evidence…",
    }),
  )
  expect(screen.getByText(/may contain secrets/)).toBeTruthy()
  expect(deleted).toEqual([])
  fireEvent.click(
    screen.getByRole("button", { name: "Choose folder and save…" }),
  )
  await waitFor(() => expect(transfers.evidence).toHaveLength(1))
  const [{ files, destination, name }] = transfers.evidence
  expect(destination).toBe("/home/me")
  expect(name).toMatch(/^pods-1-evidence-\d{8}-\d{6}$/)
  expect(files.documents.map(({ file }) => file)).toEqual([
    "pod.yaml",
    "events.txt",
  ])
  expect(JSON.stringify(files)).not.toContain("inline-value")
  expect(files.logs.map(({ file }) => file)).toEqual([
    "pods-1_app.log",
    "pods-1_app_previous.log",
    "pods-1_side.log",
  ])
  expect(files.contents.notes).toEqual([
    "No previous run, so there is no previous log: pods-1 side",
  ])

  // Continues even after leaving the working screen, and shows in the result row.
  fireEvent.click(screen.getByRole("button", { name: /^Back to Pod/ }))
  expect(screen.getByText(/Saving evidence…/)).toBeTruthy()
  act(() => transfers.emit({ kind: "files", done: 2 }))
  expect(screen.getByText("2 of 3 logs").getAttribute("aria-hidden")).toBe(
    "true",
  )
  act(() =>
    transfers.emit({
      kind: "end",
      error: null,
      path: "/home/me/x",
      warning: "pods-1 app: gone",
    }),
  )
  expect(
    screen.getByText(/Evidence saved to \/home\/me\/x\. 1 item missing/),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Show in folder" }))
  expect(revealed).toEqual(["/home/me/x"])
})

it("UI-side reading counts as exporting, and after cancelling, a late answer does not export", async () => {
  const { api, transfers } = richApi()
  const { desktop, picked } = fakeDesktopApi()
  picked.folder = "/home/me"
  let answer = () => {}
  const read = api.readObject
  api.readObject = async (...args) => {
    await new Promise<void>((resolve) => {
      answer = resolve
    })
    return read(...args)
  }
  await openCluster(api, fakeSettings().store, desktop)
  await openPod()
  await chooseAction("Save evidence…")
  const start = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Choose folder and save…" }),
    )
  start()
  await screen.findByText("Reading the YAML and events…")
  // Asks before closing.
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  const alert = screen.getByRole("alert")
  expect(alert.textContent).toContain("cancel saving the evidence")
  fireEvent.click(within(alert).getAllByRole("button")[0])
  const cancel = screen.getByRole("button", { name: "Cancel" })
  cancel.focus()
  fireEvent.click(cancel)
  expect(await screen.findByText("Cancelled. Nothing was saved.")).toBeTruthy()
  // Even when Cancel is removed, keep focus inside the pane.
  const save = screen.getByRole("button", { name: "Choose folder and save…" })
  expect(document.activeElement).toBe(save)
  await act(async () => answer())
  expect(transfers.evidence).toEqual([])

  start()
  await screen.findByText("Reading the YAML and events…")
  expect(document.activeElement).toBe(save)
  expect(save.getAttribute("aria-disabled")).toBe("true")
  await act(async () => answer())
  await waitFor(() => expect(transfers.evidence).toHaveLength(1))

  // The Delete and Kill questions also say that the export will stop.
  fireEvent.click(screen.getByRole("button", { name: "Kill" }))
  expect(screen.getByRole("alert").textContent).toContain(
    "The pane closes and cancels saving the evidence.",
  )
})
