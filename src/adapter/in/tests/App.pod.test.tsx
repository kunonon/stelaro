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
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type { PortForward } from "@/domain/port-forward"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  // Do not carry replacements such as matchMedia over to later tests.
  vi.unstubAllGlobals()
})

it("while read-only, Pod Delete and Kill are disabled with a reason", async () => {
  const { api, deleted } = fakeApi()
  await openCluster(api, undefined, undefined, { writable: false })
  await openPod()

  for (const name of ["Delete", "Kill"]) {
    const button = screen.getByRole("button", { name })
    expect(button.getAttribute("aria-disabled")).toBe("true")
    expect(button.querySelector('svg[data-icon="lock"]')).not.toBeNull()
    fireEvent.click(button)
  }
  expect(screen.queryByRole("alert")).toBeNull()
  expect(deleted).toEqual([])
})

it.each([
  ["Delete", false],
  ["Kill", true],
] as const)(
  "%s asks, deletes the Pod, closes the pane and re-reads the list",
  async (name, force) => {
    const { api, deleted, listed } = fakeApi()
    await openCluster(api)
    await openPod()

    fireEvent.click(screen.getByRole("button", { name }))
    const question = screen.getByRole("alert")
    expect(question.textContent).toContain(
      `${name} pod pods-1 in namespace kube-system on dev?`,
    )
    // Even while asking, the heading button and the bar's confirm button can be told apart by name.
    expect(screen.getAllByRole("button", { name })).toHaveLength(1)
    // Canceling does nothing.
    fireEvent.click(within(question).getByRole("button", { name: "Cancel" }))
    expect(screen.queryByRole("alert")).toBeNull()
    expect(deleted).toEqual([])

    fireEvent.click(screen.getByRole("button", { name }))
    const listedBefore = listed.length
    fireEvent.click(
      within(screen.getByRole("alert")).getByRole("button", {
        name: `${name} pod`,
      }),
    )
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    // Pass the uid of the body the pane read, so as not to delete another Pod recreated with the
    // same name.
    expect(deleted).toEqual([
      { namespace: "kube-system", name: "pods-1", uid: "uid-of-body", force },
    ])
    expect(listed.length).toBeGreaterThan(listedBefore)
  },
)

it.each(["Delete", "Kill"])(
  "Escape while asking about %s cancels only the question and returns to the button; again closes the pane",
  async (name) => {
    const { api, deleted } = fakeApi()
    await openCluster(api)
    await openPod()
    // As when pressing by keyboard, ask with focus on the button.
    const button = screen.getByRole("button", { name })
    button.focus()
    fireEvent.click(button)
    const pressEscape = (init = {}) =>
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
        ...init,
      })
    expect(document.activeElement?.textContent).toBe("Cancel")

    pressEscape()
    expect(screen.queryByRole("alert")).toBeNull()
    expect(document.activeElement).toBe(button)
    expect(screen.getByRole("dialog")).toBeTruthy()
    // Holding the key does not close repeatedly.
    pressEscape({ repeat: true })
    expect(screen.getByRole("dialog")).toBeTruthy()

    pressEscape()
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(deleted).toEqual([])
  },
)

it("Escape while asking whether the pane may close cancels only the question and keeps edits", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const manifest = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Manifest",
  })
  const edited = `${manifest.value}# draft\n`
  fireEvent.change(manifest, { target: { value: edited } })
  manifest.focus()

  fireEvent.keyDown(manifest, { key: "Escape" })
  expect(screen.getByRole("alert").textContent).toContain(
    "Discard unsaved changes?",
  )
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
  expect(screen.queryByRole("alert")).toBeNull()
  expect(document.activeElement).toBe(manifest)
  expect(manifest.value).toBe(edited)
})

it("with two contexts of the same name open, asks with a mark telling which connection to delete from", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await waitFor(() =>
    expect(screen.getAllByRole("tab", { name: /^dev/ })).toHaveLength(2),
  )
  // Return to the first tab.
  fireEvent.click(screen.getAllByRole("tab", { name: /^dev/ })[0])
  await openPod()

  fireEvent.click(screen.getByRole("button", { name: "Delete" }))
  const name = within(
    screen.getByRole("group", { name: "Connection" }),
  ).getByRole("button", { name: /^dev/, hidden: true }).textContent
  expect(name).not.toBe("dev")
  expect(screen.getByRole("alert").textContent).toContain(
    `Delete pod pods-1 in namespace kube-system on ${name}?`,
  )
})

it("Delete and Kill questions add what is lost only when the pane closes and something would be lost", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openPod()

  // If there is nothing to lose, the text is as before.
  fireEvent.click(screen.getByRole("button", { name: "Delete" }))
  expect(screen.getByRole("alert").textContent).toContain(
    "Delete pod pods-1 in namespace kube-system on dev?",
  )
  expect(screen.getByRole("alert").textContent).not.toContain("The pane closes")
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", { name: "Cancel" }),
  )

  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const manifest = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Manifest",
  })
  fireEvent.change(manifest, {
    target: { value: `${manifest.value}# draft\n` },
  })
  fireEvent.click(screen.getByRole("button", { name: "Delete" }))
  expect(screen.getByRole("alert").textContent).toContain(
    "on dev? The pane closes and discards unsaved changes.",
  )
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", { name: "Cancel" }),
  )
  fireEvent.click(screen.getByRole("button", { name: "Kill" }))
  expect(screen.getByRole("alert").textContent).toContain(
    "on dev? The pane closes and discards unsaved changes.",
  )
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", { name: "Cancel" }),
  )

  // If there are several things to lose, list them together.
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  await act(async () => {})
  fireEvent.click(screen.getByRole("button", { name: "Delete" }))
  expect(screen.getByRole("alert").textContent).toContain(
    "The pane closes, ends the terminal session and discards unsaved changes.",
  )
})

it("while deleting a Pod, neither Delete nor Kill can be pressed, and the pressed one shows progress", async () => {
  const { api } = fakeApi()
  const requests: boolean[] = []
  // A cluster that returns no response.
  api.deleteObject = (_connectionId, _target, deletion) => {
    requests.push(deletion.gracePeriodSeconds === 0)
    return new Promise(() => {})
  }
  await openCluster(api)
  await openPod()

  fireEvent.click(screen.getByRole("button", { name: "Delete" }))
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", {
      name: "Delete pod",
    }),
  )

  const remove = screen.getByRole<HTMLButtonElement>("button", {
    name: "Delete",
  })
  const kill = screen.getByRole<HTMLButtonElement>("button", { name: "Kill" })
  expect(remove.getAttribute("aria-disabled")).toBe("true")
  expect(kill.getAttribute("aria-disabled")).toBe("true")
  expect(remove.querySelector("svg")?.getAttribute("class")).toContain(
    "animate-spin",
  )
  expect(kill.querySelector("svg")?.getAttribute("class")).not.toContain(
    "animate-spin",
  )
  fireEvent.click(kill)
  expect(screen.queryByRole("alert")).toBeNull()
  expect(requests).toEqual([false])
})

it("closing and reopening the pane mid-delete does not close the reopened pane when the delete finishes", async () => {
  const { api } = fakeApi()
  let finish: () => void = () => {}
  // A cluster with slow responses.
  api.deleteObject = () =>
    new Promise((resolve) => {
      finish = () => resolve({ kind: "done", object: null, warnings: [] })
    })
  await openCluster(api)
  await openPod()

  fireEvent.click(screen.getByRole("button", { name: "Delete" }))
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", {
      name: "Delete pod",
    }),
  )
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await openPod()

  await act(async () => finish())

  // A reopened pane is unrelated to the previous pane's deletion.
  const pane = await screen.findByRole("dialog")
  expect(
    within(pane).getByRole<HTMLButtonElement>("button", { name: "Delete" })
      .disabled,
  ).toBe(false)
  await expect(
    waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), {
      timeout: 300,
    }),
  ).rejects.toThrow()
})

it("switching to read-only while asking to delete withdraws it and keeps the may-close question", async () => {
  const { api, deleted } = fakeApi()
  await openCluster(api, fakeSettings().store)
  await openPod()
  // The button on the connection row. Its name is the visible text (Writable or Read-only) and
  // changes with each press.
  // While the pane is shown, the screen behind remains available to screen readers.
  const toggle = (name: "Writable" | "Read-only") =>
    screen.getByRole("button", { name })

  fireEvent.click(screen.getByRole("button", { name: "Kill" }))
  expect(screen.getByRole("alert").textContent).toContain(
    "Kill pod pods-1 in namespace kube-system on dev?",
  )
  fireEvent.click(toggle("Writable"))
  // The read-only value changes after it arrives from the implementation side.
  await waitFor(() => expect(toggle("Read-only")).toBeTruthy())
  expect(screen.queryByRole("alert")).toBeNull()
  expect(deleted).toEqual([])

  // The question about discarding unsaved edits remains even after switching to read-only.
  fireEvent.click(toggle("Read-only"))
  await waitFor(() => expect(toggle("Writable")).toBeTruthy())
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const manifest = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Manifest",
  })
  fireEvent.change(manifest, {
    target: { value: `${manifest.value}# draft\n` },
  })
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(screen.getByRole("alert").textContent).toContain(
    "Discard unsaved changes?",
  )
  fireEvent.click(toggle("Writable"))
  await waitFor(() => expect(toggle("Read-only")).toBeTruthy())
  expect(screen.getByRole("alert").textContent).toContain(
    "Discard unsaved changes?",
  )
})

it("if the Pod cannot be deleted, shows the reason without closing the pane and returns focus to Delete", async () => {
  const { api } = fakeApi()
  api.deleteObject = async () => ({
    kind: "rejected",
    code: 403,
    error: 'pods "pods-1" is forbidden',
    conflict: false,
    replaced: false,
    changed: false,
    causes: [],
  })
  await openCluster(api)
  await openPod()

  // As when pressing by keyboard, ask with focus on Delete.
  const remove = screen.getByRole("button", { name: "Delete" })
  remove.focus()
  fireEvent.click(remove)
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", {
      name: "Delete pod",
    }),
  )
  expect((await screen.findByRole("alert")).textContent).toContain(
    "is forbidden",
  )
  expect(screen.queryByRole("dialog")).not.toBeNull()
  // When the bar disappears the delete is still running, so Delete must be able to receive focus
  // even while disabled.
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Delete" }),
  )
})

it("the Ports tab forwards declared and written ports and shows this Pod's forwards", async () => {
  const { api, portForwards } = fakeApi()
  const { desktop, opened } = fakeDesktopApi()
  // Forwarding works while read-only too.
  await openCluster(api, undefined, desktop, { writable: false })
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Ports" }))

  // UDP ports are not shown.
  expect(screen.queryByRole("button", { name: "Forward port 53" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Forward port 8080" }))
  await waitFor(() =>
    expect(portForwards.started).toEqual([
      [
        "c1",
        {
          namespace: "kube-system",
          target: { kind: "/Pod", name: "pods-1" },
          port: 8080,
          localPort: 8080,
        },
      ],
    ]),
  )
  const forwards = await screen.findByRole("list", { name: "Port forwards" })
  expect(forwards.textContent).toContain("127.0.0.1:8080 → pod/pods-1:8080")

  // Forwards of another connection, namespace or Pod are not shown in this Pod's Ports tab.
  const other = (overrides: Partial<PortForward>): PortForward => ({
    id: 100 + (overrides.port ?? 0),
    connectionId: "c1",
    namespace: "kube-system",
    target: { kind: "/Pod", name: "pods-1" },
    pod: "pods-1",
    port: 9000,
    localPort: 9000,
    tcpConnections: 0,
    error: null,
    failures: 0,
    lastFailure: null,
    ...overrides,
  })
  act(() =>
    portForwards.set([
      ...portForwards.list,
      other({ connectionId: "c2", port: 9001, localPort: 9001 }),
      other({ namespace: "default", port: 9002, localPort: 9002 }),
      other({
        target: { kind: "/Pod", name: "pods-2" },
        port: 9003,
        localPort: 9003,
      }),
      // Even if connected to this Pod, one started by choosing a Service appears in the Service's
      // Ports.
      other({
        target: { kind: "/Service", name: "pods-1" },
        port: 9004,
        localPort: 9004,
      }),
    ]),
  )
  const mine = within(
    screen.getByRole("list", { name: "Port forwards" }),
  ).getAllByRole("listitem")
  expect(mine).toHaveLength(1)
  expect(mine[0].textContent).toContain("127.0.0.1:8080 → pod/pods-1:8080")

  // Emptying the local port lets a free number be chosen for a written port.
  fireEvent.change(screen.getByRole("textbox", { name: "Pod port" }), {
    target: { value: "80" },
  })
  fireEvent.click(screen.getByRole("button", { name: "Forward" }))
  await waitFor(() =>
    expect(portForwards.started[1]).toEqual([
      "c1",
      {
        namespace: "kube-system",
        target: { kind: "/Pod", name: "pods-1" },
        port: 80,
        localPort: null,
      },
    ]),
  )
  await waitFor(() =>
    expect(
      screen.getByRole("list", { name: "Port forwards" }).textContent,
    ).toContain("127.0.0.1:49152 → pod/pods-1:80"),
  )

  const first = within(
    screen.getByRole("list", { name: "Port forwards" }),
  ).getAllByRole("listitem")[0]
  // Choose a scheme from the Open in browser menu and open.
  const openWith = async (url: string) => {
    fireEvent.click(
      within(first).getByRole("button", {
        name: "Open in browser 127.0.0.1:8080",
      }),
    )
    fireEvent.click(await screen.findByRole("menuitem", { name: url }))
    await waitFor(() =>
      expect(screen.queryByRole("menuitem", { name: url })).toBeNull(),
    )
  }
  await openWith("http://127.0.0.1:8080")
  await waitFor(() => expect(opened).toEqual(["http://127.0.0.1:8080"]))
  await openWith("https://127.0.0.1:8080")
  await waitFor(() =>
    expect(opened).toEqual(["http://127.0.0.1:8080", "https://127.0.0.1:8080"]),
  )
})

it("if the local port is in use, the row shows the reason and Use a free port, which starts on a free number", async () => {
  const { api, portForwards } = fakeApi()
  const start = api.startPortForward
  api.startPortForward = async (connectionId, request) =>
    request.localPort === null
      ? start(connectionId, request)
      : { kind: "portInUse", localPort: request.localPort }
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Ports" }))

  fireEvent.click(screen.getByRole("button", { name: "Forward port 8080" }))
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toBe("Local port 8080 is used by another program.")
  const row = alert.closest("li")
  const free = screen.getByRole("button", {
    name: "Use a free port for Pod port 8080",
  })
  act(() => free.focus())
  fireEvent.click(free)
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  // The pressed button disappears, so focus stays on the same row.
  expect(document.activeElement).toBe(row)
  expect(
    screen.getByRole("list", { name: "Port forwards" }).textContent,
  ).toContain("127.0.0.1:49152 → pod/pods-1:8080")

  // If another forward uses it, show the target and cluster.
  act(() =>
    portForwards.set(
      portForwards.list.map((forward) => ({ ...forward, localPort: 8080 })),
    ),
  )
  fireEvent.click(screen.getByRole("button", { name: "Forward port 8080" }))
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Local port 8080 is used by the forward to pod/pods-1:8080 in dev.",
  )
})

it("an invalid port number shows why Forward cannot be pressed below the field, linked to it", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Ports" }))

  const podPort = screen.getByRole("textbox", { name: "Pod port" })
  const localPort = screen.getByRole("textbox", { name: "Local port" })
  const forward = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "Forward" })

  // While empty, say nothing yet.
  expect(podPort.getAttribute("aria-invalid")).toBeNull()
  expect(forward().disabled).toBe(true)

  fireEvent.change(podPort, { target: { value: "70000" } })
  expect(forward().disabled).toBe(true)
  expect(podPort.getAttribute("aria-invalid")).toBe("true")
  const podHint = document.getElementById(
    podPort.getAttribute("aria-describedby") ?? "",
  )
  expect(podHint?.textContent).toBe("Pod port must be a number from 1 to 65535")

  fireEvent.change(podPort, { target: { value: "80" } })
  fireEvent.change(localPort, { target: { value: "80a" } })
  expect(forward().disabled).toBe(true)
  expect(podPort.getAttribute("aria-invalid")).toBeNull()
  expect(localPort.getAttribute("aria-invalid")).toBe("true")
  const localHint = document.getElementById(
    localPort.getAttribute("aria-describedby") ?? "",
  )
  expect(localHint?.textContent).toBe(
    "Local port must be a number from 1 to 65535",
  )

  fireEvent.change(localPort, { target: { value: "8080" } })
  expect(forward().disabled).toBe(false)
  expect(localPort.getAttribute("aria-invalid")).toBeNull()
  expect(localPort.getAttribute("aria-describedby")).toBeNull()
})

it("the status bar shows the forward count across all clusters, and they can be stopped from the list", async () => {
  const { api, portForwards } = fakeApi()
  await openCluster(api)
  // Not shown while there are no forwards.
  expect(screen.queryByRole("button", { name: /port forward/ })).toBeNull()

  act(() =>
    portForwards.set([
      {
        id: 7,
        connectionId: "c1",
        namespace: "kube-system",
        target: { kind: "/Pod", name: "pods-1" },
        pod: "pods-1",
        port: 8080,
        localPort: 18080,
        tcpConnections: 2,
        error: "connection reset by peer",
        failures: 0,
        lastFailure: null,
      },
    ]),
  )
  fireEvent.click(
    screen.getByRole("button", { name: "1 port forward, 1 failing" }),
  )
  const list = await screen.findByRole("list", { name: "Port forwards" })
  expect(screen.getByRole("dialog", { name: "Port forwards" })).toBeTruthy()
  // Show the cluster name, not the connection ID.
  expect(list.textContent).toContain("dev · kube-system")
  expect(list.textContent).toContain("127.0.0.1:18080 → pod/pods-1:8080")
  expect(list.textContent).toContain("2 connections")
  expect(list.textContent).toContain("connection reset by peer")

  const stop = within(list).getByRole("button", {
    name: "Stop 127.0.0.1:18080",
  })
  // Focus moves to the top of the list one frame after opening. Wait first to fix the order of
  // operations.
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(list).getByRole("button", { name: /^Open in browser/ }),
    ),
  )
  // In real use, microtasks run between focus moving and the press. Pressing at once would remove
  // Stop before Base UI checks where focus went, and it would mistake it for leaving the list and
  // close.
  await act(async () => stop.focus())
  fireEvent.click(stop)
  await waitFor(() => expect(portForwards.stopped).toEqual([7]))
  // Stopping the last one does not remove the open list.
  await screen.findByRole("button", { name: "0 port forwards" })
  const popup = screen.getByRole("dialog", { name: "Port forwards" })
  // Only the no-forwards text and the button to start another forward remain.
  expect(popup.textContent).toBe("No port forwardsForward to a host…")
  // The pressed Stop disappears, so focus stays inside the list.
  expect(popup.contains(document.activeElement)).toBe(true)
  // When closed, remove it and move focus to the neighboring Operation Log.
  fireEvent.keyDown(document.activeElement ?? popup, { key: "Escape" })
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /port forward/ })).toBeNull(),
  )
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Operation Log" }),
    ),
  )
})

it("opening Pod details subscribes only the one forward list shared with the status bar and shows earlier forwards", async () => {
  const { api, portForwards } = fakeApi()
  await openCluster(api)
  act(() =>
    portForwards.set([
      {
        id: 7,
        connectionId: "c1",
        namespace: "kube-system",
        target: { kind: "/Pod", name: "pods-1" },
        pod: "pods-1",
        port: 8080,
        localPort: 18080,
        tcpConnections: 0,
        error: null,
        failures: 0,
        lastFailure: null,
      },
    ]),
  )
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Ports" }))

  const forwards = await screen.findByRole("list", { name: "Port forwards" })
  expect(forwards.textContent).toContain("127.0.0.1:18080 → pod/pods-1:8080")
  expect(portForwards.watches).toBe(1)
  expect(portForwards.listeners.size).toBe(1)
})

// The option to read the previous run. Cannot be chosen if there is none.
const previousRun = () => screen.getByRole("option", { name: /^Previous run/ })
const choosePreviousRun = () =>
  fireEvent.change(screen.getByRole("combobox", { name: "Log range" }), {
    target: { value: "previous" },
  })

it("for a single Pod, the read status decides whether there is a previous run, and Previous run reads with previous", async () => {
  const { api, logs, logTargets } = fakeApi()
  const base = api.getResource
  let restarted = false
  api.getResource = async (connectionId, target) => {
    const object = (await base(connectionId, target)) as Record<string, unknown>
    return restarted
      ? {
          ...object,
          status: {
            ...(object.status as Record<string, unknown>),
            containerStatuses: [
              { name: "app", lastState: { terminated: { exitCode: 137 } } },
            ],
          },
        }
      : object
  }
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  await waitFor(() => expect(logTargets).toHaveLength(1))
  expect(previousRun()).toHaveProperty("disabled", true)

  // When a restart is seen while following, re-read the Pod so it becomes selectable.
  restarted = true
  act(() =>
    logs.emit({ kind: "restarted", at: null, missed: false, ended: null }),
  )
  await waitFor(() => expect(previousRun()).toHaveProperty("disabled", false))
  choosePreviousRun()
  await waitFor(() =>
    expect(logTargets[logTargets.length - 1]).toMatchObject({
      pod: "pods-1",
      container: "app",
      read: { kind: "previous" },
    }),
  )
})

// Replaces the status of the Pod body. Calls status() on each read.
function withStatus(
  api: ReturnType<typeof fakeApi>["api"],
  status: () => Record<string, unknown>,
) {
  const base = api.getResource
  api.getResource = async (connectionId, target) => {
    const object = (await base(connectionId, target)) as Record<string, unknown>
    return target.kind.kind === "Pod"
      ? { ...object, metadata: { name: "pods-1", uid: "u" }, status: status() }
      : object
  }
}

const crashed = (state: Record<string, unknown>) => ({
  phase: "Running",
  conditions: [{ type: "Ready", status: "False" }],
  containerStatuses: [
    { name: "app", ready: false, ...state },
    { name: "other", ready: true, state: { running: {} } },
  ],
})
const RUN = { terminated: { exitCode: 137, reason: "OOMKilled" } }

it("Open logs on a not-ready reason opens the logs of the finished run and moves focus to the Logs tab", async () => {
  const { api, logTargets } = fakeApi()
  let status = crashed({
    state: { waiting: { reason: "CrashLoopBackOff" } },
    lastState: RUN,
  })
  withStatus(api, () => status)
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Why this Pod is not ready")
  fireEvent.click(screen.getByRole("button", { name: "Open logs of app" }))
  await waitFor(() =>
    expect(logTargets[logTargets.length - 1]).toMatchObject({
      container: "app",
      read: { kind: "previous" },
    }),
  )
  const logsTab = screen.getByRole("tab", { name: "Logs" })
  expect(logsTab.getAttribute("aria-selected")).toBe("true")
  expect(document.activeElement).toBe(logsTab)

  // If the current state is the finished run, Previous run is not selected.
  status = crashed({ state: RUN })
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Refresh" }),
  )
  await screen.findByText(/OOMKilled in container app/)
  fireEvent.click(screen.getByRole("button", { name: "Open logs of app" }))
  await waitFor(() =>
    expect(logTargets[logTargets.length - 1]).toMatchObject({
      container: "app",
      read: { kind: "follow" },
    }),
  )
})

it("arriving via Open logs clears the previous search and filters to show all lines; reselecting the tab keeps them", async () => {
  const { api, logs } = fakeApi()
  withStatus(api, () => crashed({ state: RUN }))
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Why this Pod is not ready")
  const openTab = (name: string) =>
    fireEvent.click(screen.getByRole("tab", { name }))
  const field = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "Find in logs" })
  openTab("Logs")
  fireEvent.change(field(), { target: { value: "line 10" } })
  fireEvent.click(screen.getByRole("button", { name: "Only matching lines" }))
  openTab("Overview")
  openTab("Logs")
  expect(field().value).toBe("line 10")

  openTab("Overview")
  fireEvent.click(screen.getByRole("button", { name: "Open logs of app" }))
  expect(field().value).toBe("")
  expect(
    screen
      .getByRole("button", { name: "Only matching lines" })
      .getAttribute("aria-pressed"),
  ).toBe("false")
  act(() =>
    logs.emit({ kind: "lines", lines: [{ time: null, text: "panic: lost" }] }),
  )
  await waitFor(() =>
    expect(screen.getByRole("log").textContent).toContain("panic: lost"),
  )
})

it("once ready, removes the reason section and moves focus that was inside it to the overview panel", async () => {
  const { api } = fakeApi()
  let status: Record<string, unknown> = crashed({ state: RUN })
  withStatus(api, () => status)
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  const openLogs = await screen.findByRole("button", {
    name: "Open logs of app",
  })
  openLogs.focus()
  status = {
    phase: "Running",
    conditions: [{ type: "Ready", status: "True" }],
  }
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Refresh" }),
  )
  await waitFor(() =>
    expect(screen.queryByText("Why this Pod is not ready")).toBeNull(),
  )
  expect(document.activeElement).toBe(
    screen.getByRole("tabpanel", { name: "Overview" }),
  )
})

it("if only the container becomes ready and Open logs goes, keeps the section and moves focus to the overview panel", async () => {
  const { api } = fakeApi()
  let status: Record<string, unknown> = crashed({ state: RUN })
  withStatus(api, () => status)
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  const openLogs = await screen.findByRole("button", {
    name: "Open logs of app",
  })
  openLogs.focus()
  status = {
    ...status,
    containerStatuses: [
      { name: "app", ready: true, state: { running: {} } },
      { name: "other", ready: false, state: { running: {} } },
    ],
  }
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Refresh" }),
  )
  await screen.findByText(/Running, container other is not ready/)
  expect(screen.queryByRole("button", { name: "Open logs of app" })).toBeNull()
  expect(document.activeElement).toBe(
    screen.getByRole("tabpanel", { name: "Overview" }),
  )
})

it("the button for Warnings over the limit opens the Events tab and moves focus to that tab", async () => {
  const { api } = fakeApi()
  withStatus(api, () => crashed({ state: RUN }))
  const base = api.listResources
  api.listResources = async (connectionId, kind, ...rest) =>
    kind.kind === "Event"
      ? {
          columns: ["Last Seen", "Type", "Reason", "Message"],
          rows: Array.from({ length: 11 }, (_, at) => ({
            key: `e${at}`,
            name: `e${at}`,
            namespace: "kube-system",
            cells: [`${at + 1}s`, "Warning", "Failed", `try ${at}`],
          })),
          truncated: false,
        }
      : base(connectionId, kind, ...rest)
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  const more = await screen.findByRole("button", { name: "1 more in Events" })
  more.focus()
  fireEvent.click(more)
  const eventsTab = screen.getByRole("tab", { name: "Events" })
  expect(eventsTab.getAttribute("aria-selected")).toBe("true")
  expect(document.activeElement).toBe(eventsTab)
})
