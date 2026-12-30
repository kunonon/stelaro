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
import { DEFAULT_SETTINGS } from "@/domain/settings"
import { TEMPORARY_LABEL, WAIT_COMMAND } from "@/domain/temporary-pod"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

// app crashes right after starting. The volumes are a mountable one and a subPath one.
const POD = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: {
    name: "pods-1",
    namespace: "kube-system",
    uid: "uid-of-body",
    labels: { app: "web" },
  },
  spec: {
    initContainers: [{ name: "migrate", image: "web" }],
    containers: [
      {
        name: "app",
        image: "web",
        command: ["web"],
        securityContext: { runAsUser: 1000 },
        volumeMounts: [
          { name: "data", mountPath: "/data" },
          { name: "conf", mountPath: "/etc/web.conf", subPath: "web.conf" },
        ],
      },
    ],
    volumes: [
      { name: "data", persistentVolumeClaim: { claimName: "web-data" } },
      { name: "conf", configMap: { name: "web" } },
    ],
  },
  status: { phase: "Running", containerStatuses: [{ name: "app", state: {} }] },
}

const button = (name: string | RegExp) =>
  screen.getByRole<HTMLButtonElement>("button", { name })
const press = (name: string | RegExp) => fireEvent.click(button(name))

// Opens the Debug screen from the Pod's Terminal tab.
async function openDebug(fake: ReturnType<typeof fakeApi>, pod: object = POD) {
  const base = fake.api.getResource
  fake.api.getResource = async (connectionId, target) =>
    target.kind.kind === "Pod" ? pod : base(connectionId, target)
}
async function openTerminal() {
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Terminal" }))
}
const connected = (container = "app") => ({
  kind: "connected" as const,
  container,
  input: true,
  stdinOnce: false,
})

async function start() {
  const fake = fakeApi()
  await openDebug(fake)
  const { store, saved } = fakeSettings()
  await openCluster(fake.api, store)
  await openTerminal()
  press("Debug…")
  await act(async () => {})
  return { ...fake, saved }
}

// Creates a copy and proceeds until connected. Returns the copy's name.
async function createCopy(fake: ReturnType<typeof fakeApi>) {
  fireEvent.click(screen.getByRole("checkbox", { name: "Debug a copy" }))
  press("Create and connect")
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(1))
  act(() => fake.terminals.emit(connected()))
  return fake.terminals.opened[0].pod
}

it("choose profile, user ID and volumes, see the securityContext to be added, then add exactly that", async () => {
  const { terminals } = await start()
  expect(
    screen.getByText(
      /^Add a debug container to pod pods-1 in namespace kube-system on dev/,
    ),
  ).toBeTruthy()
  expect(
    screen.getByText(/stays in the pod until the pod is recreated/),
  ).toBeTruthy()
  // The default is general. The container is not running, so More options is open from the start.
  expect(screen.getByText(/"SYS_PTRACE"/)).toBeTruthy()
  fireEvent.change(screen.getByRole("combobox", { name: "Profile" }), {
    target: { value: "restricted" },
  })
  expect(
    screen.getByText(/An image that runs as root does not start/),
  ).toBeTruthy()
  // 0 cannot be chosen under restricted. Shows why it cannot be pressed and sends nothing.
  fireEvent.change(screen.getByRole("textbox", { name: "User ID" }), {
    target: { value: "0" },
  })
  expect(button("Add and connect").getAttribute("aria-disabled")).toBe("true")
  press("Add and connect")
  expect(terminals.opened).toEqual([])
  press("Use 1000")
  expect(screen.getByText(/1000 is the user of app/)).toBeTruthy()
  // subPath mounts cannot be added, and are named.
  expect(
    screen.getByText(/cannot use subPath: \/etc\/web.conf \(conf\)/),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("checkbox", { name: "Mount volumes" }))
  press("Add and connect")
  await act(async () => {})
  expect(terminals.opened[0].mode).toEqual({
    kind: "debug",
    uid: "uid-of-body",
    image: "busybox",
    securityContext: {
      allowPrivilegeEscalation: false,
      capabilities: { drop: ["ALL"] },
      runAsNonRoot: true,
      runAsUser: 1000,
      seccompProfile: { type: "RuntimeDefault" },
    },
    volumeMounts: [{ name: "data", mountPath: "/data" }],
  })
  // The pressed button is removed, so focus is on Disconnect.
  await waitFor(() => expect(document.activeElement).toBe(button("Disconnect")))
})

it("reports a profile below the namespace's enforced level, and says it cannot decide if labels are unreadable", async () => {
  const fake = fakeApi()
  await openDebug(fake)
  const reads: unknown[] = []
  fake.api.readObject = async (_connectionId, target, fields) => {
    if (target.kind.kind !== "Namespace")
      return { kind: "refused", code: 404, error: "none", retryable: false }
    reads.push([target.name, fields])
    return {
      kind: "read",
      readAt: 0,
      object: {
        metadata: {
          labels: { "pod-security.kubernetes.io/enforce": "baseline" },
        },
      },
    }
  }
  await openCluster(fake.api)
  await openTerminal()
  // Not read until the screen is opened.
  expect(reads).toEqual([])
  press("Debug…")
  expect(
    await screen.findByText(/enforces the baseline .* SYS_PTRACE/),
  ).toBeTruthy()
  expect(reads).toEqual([["kube-system", ["metadata/labels"]]])
  fireEvent.change(screen.getByRole("combobox", { name: "Profile" }), {
    target: { value: "baseline" },
  })
  expect(screen.getByText(/The debug container meets it/)).toBeTruthy()
  cleanup()

  await start()
  expect(
    screen.getByText(/cannot be determined: could not read its labels/),
  ).toBeTruthy()
})

it("shows contents before creating a copy, creates and connects, and after disconnect deletes by uid and unregisters", async () => {
  const fake = await start()
  fireEvent.click(screen.getByRole("checkbox", { name: "Debug a copy" }))
  expect(
    screen.getByText(/^Create a debug copy of pod pods-1 in namespace/),
  ).toBeTruthy()
  expect(screen.getByText(/PersistentVolumeClaim web-data/)).toBeTruthy()
  expect(
    screen
      .getByRole<HTMLInputElement>("textbox", { name: "Image" })
      .matches(":disabled"),
  ).toBe(true)
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Run the init containers" }),
  )
  press("Create and connect")
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(1))
  const [manifest] = fake.temporaryPods.created as [
    { metadata: { name: string; labels: object }; spec: typeof POD.spec },
  ]
  const { name } = manifest.metadata
  expect(name).toMatch(/^pods-1-debug-[a-z0-9]{5}$/)
  expect(manifest.metadata.labels).toEqual({ [TEMPORARY_LABEL]: "debug-copy" })
  expect(manifest.spec.containers[0].command).toEqual(WAIT_COMMAND)
  expect(manifest.spec).not.toHaveProperty("initContainers")
  expect(fake.terminals.opened[0]).toMatchObject({
    namespace: "kube-system",
    pod: name,
    container: "app",
    mode: { kind: "temporary", uid: "uid-of-copy" },
  })
  act(() => fake.terminals.emit(connected()))
  expect(
    screen.getByText(new RegExp(`^Shell in app of the debug copy ${name}`)),
  ).toBeTruthy()
  // While connected, do not ask whether to delete.
  expect(screen.queryByRole("button", { name: /^Delete the copy/ })).toBeNull()

  press("Disconnect")
  // Asked in only one place. Not deleted automatically.
  expect(
    screen.getAllByText(new RegExp(`The debug copy ${name} is still in`)),
  ).toHaveLength(1)
  expect(fake.deleted).toEqual([])
  press(`Delete the copy ${name}`)
  await waitFor(() =>
    expect(screen.queryByText(new RegExp(`debug copy ${name}`))).toBeNull(),
  )
  expect(fake.deleted).toEqual([
    { namespace: "kube-system", name, uid: "uid-of-copy", force: false },
  ])
  expect(fake.temporaryPods.released).toEqual([1])
})

it("if the copy cannot be created, shows the reason, stays on the screen and does not connect", async () => {
  const fake = await start()
  fake.temporaryPods.next = async () => ({
    outcome: {
      kind: "rejected",
      code: 403,
      error: "exceeded quota: pods",
      conflict: false,
      replaced: false,
      changed: false,
      causes: [],
    },
    holdId: null,
  })
  fireEvent.click(screen.getByRole("checkbox", { name: "Debug a copy" }))
  press("Create and connect")
  expect(
    await screen.findByText("Nothing was created: exceeded quota: pods"),
  ).toBeTruthy()
  expect(fake.terminals.opened).toEqual([])
  expect(screen.queryByText(/The debug copy .* is still/)).toBeNull()

  // If the result is unknown, keep showing the name. There is no uid, so no delete button.
  fake.temporaryPods.next = async () => ({
    outcome: { kind: "unanswered", error: "no response" },
    holdId: null,
  })
  press("Create and connect")
  expect(
    await screen.findByText(/Could not confirm whether the debug copy pods-1-/),
  ).toBeTruthy()
  expect(screen.queryByRole("button", { name: /^Delete the copy/ })).toBeNull()
  fireEvent.click(button(/^Dismiss pods-1-debug-/))
  expect(screen.queryByText(/Could not confirm whether the debug/)).toBeNull()
})

it("after the terminal ends, deciding to keep the copy unregisters it and stops asking; reconnecting works too", async () => {
  const fake = await start()
  const name = await createCopy(fake)
  // Even when it ends with a communication failure, do not delete, and show the name.
  act(() => fake.terminals.emit({ kind: "end", error: "connection lost" }))
  press(`Open a shell in ${name}`)
  await act(async () => {})
  expect(fake.terminals.opened[1]).toMatchObject({
    pod: name,
    mode: { kind: "temporary", uid: "uid-of-copy" },
  })
  act(() => fake.terminals.emit({ kind: "end", error: null }))
  press(`Keep the copy ${name}`)
  expect(screen.queryByText(new RegExp(name))).toBeNull()
  expect(fake.temporaryPods.released).toEqual([1])
  expect(fake.deleted).toEqual([])
})

it("if it cannot be deleted, keeps it with name and reason, and deletion can be retried", async () => {
  const fake = await start()
  const name = await createCopy(fake)
  press("Disconnect")
  const remove = fake.api.deleteObject
  fake.api.deleteObject = async () => {
    throw "no response"
  }
  press(`Delete the copy ${name}`)
  expect(
    await screen.findByText(`Could not delete ${name}: no response`),
  ).toBeTruthy()
  expect(fake.temporaryPods.released).toEqual([])
  // With no response, assert neither that it could not be deleted nor that it still exists.
  fake.api.deleteObject = async () => ({
    kind: "unanswered",
    error: "timed out",
  })
  press(`Delete the copy ${name}`)
  expect(
    await screen.findByText(
      new RegExp(
        `Could not confirm whether the debug copy ${name} .* was deleted`,
      ),
    ),
  ).toBeTruthy()
  expect(screen.getByText("Timed out")).toBeTruthy()
  expect(screen.queryByText(/Could not delete|is still/)).toBeNull()
  fake.api.deleteObject = remove
  press(`Delete the copy ${name}`)
  await waitFor(() => expect(fake.deleted).toHaveLength(1))
})

it("closing the pane leaves the copy row on the tab, and closing the tab asks, naming the copy to delete", async () => {
  const fake = await start()
  const name = await createCopy(fake)
  press("Disconnect")
  press("Close")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(
    screen.getByText(
      new RegExp(`The debug copy ${name} is still in namespace`),
    ),
  ).toBeTruthy()
  // The original Pod is not open, so there is no connect button.
  expect(screen.queryByRole("button", { name: /^Open a shell/ })).toBeNull()
  press(/^Close (tab )?dev/)
  expect(screen.getByRole("alert").textContent).toContain(
    `This deletes the debug copy ${name}.`,
  )
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", {
      name: "Keep open",
    }),
  )
  press(`Keep the copy ${name}`)
  press(/^Close (tab )?dev/)
  await waitFor(() => expect(fake.disconnected).toEqual(["c1"]))
})

it("closing the pane or leaving while awaiting creation does not connect on late arrival and names the copy", async () => {
  for (const leave of ["Close", "Back to Pod pods-1"]) {
    const fake = await start()
    const next = fake.temporaryPods.next
    let answer = () => {}
    fake.temporaryPods.next = async (manifest) => {
      await new Promise<void>((resolve) => {
        answer = resolve
      })
      return next(manifest)
    }
    fireEvent.click(screen.getByRole("checkbox", { name: "Debug a copy" }))
    press("Create and connect")
    expect(
      await screen.findByText(/^Creating the debug copy pods-1-debug-/),
    ).toBeTruthy()
    press(leave)
    await act(async () => {})
    await act(async () => answer())
    expect(
      await screen.findByText(/The debug copy pods-1-debug-.* is still/),
    ).toBeTruthy()
    expect(fake.terminals.opened).toEqual([])
    cleanup()
  }
})

it("if rejected after leaving while awaiting creation, shows the reason on the tab row and close does not ask", async () => {
  for (const leave of ["Close", "Back to Pod pods-1"]) {
    const fake = await start()
    let refuse = () => {}
    fake.temporaryPods.next = () =>
      new Promise((_, reject) => {
        refuse = () => reject("exceeded quota")
      })
    fireEvent.click(screen.getByRole("checkbox", { name: "Debug a copy" }))
    press("Create and connect")
    // Waiting is also shown on the work screen.
    expect(
      screen
        .getAllByRole("status")
        .some(({ textContent }) => textContent === "Creating the copy…"),
    ).toBe(true)
    press(leave)
    await act(async () => {})
    await act(async () => refuse())
    expect(
      await screen.findByText(
        /^The debug copy pods-1-debug-.* was not created/,
      ),
    ).toBeTruthy()
    expect(screen.getByText("Exceeded quota")).toBeTruthy()
    if (leave === "Close") {
      press(/^Close (tab )?dev/)
      await waitFor(() => expect(fake.disconnected).toEqual(["c1"]))
    } else {
      press(/^Dismiss pods-1-debug-/)
      expect(screen.queryByText(/was not created/)).toBeNull()
    }
    cleanup()
  }
})

it("switching to Read-only while creating, the close question says it remains rather than that it is deleted", async () => {
  const fake = await start()
  fake.temporaryPods.next = () => new Promise(() => {})
  fireEvent.click(screen.getByRole("checkbox", { name: "Debug a copy" }))
  press("Create and connect")
  act(() => fake.readOnly.set({ c1: { kind: "readOnly" } }))
  press(/^Close (tab )?dev/)
  const question = screen
    .getAllByRole("alert")
    .map(({ textContent }) => textContent)
    .join()
  expect(question).toMatch(/The debug copy pods-1-debug-\S+ stays in the/)
  expect(question).not.toContain("deleted once created")
})

it("until Namespace labels are read, says it is still checking, without blocking start", async () => {
  const fake = fakeApi()
  await openDebug(fake)
  fake.api.readObject = () => new Promise(() => {})
  await openCluster(fake.api)
  await openTerminal()
  press("Debug…")
  expect(
    screen.getByText(
      "Checking the Pod Security level of namespace kube-system…",
    ),
  ).toBeTruthy()
  expect(button("Add and connect").getAttribute("aria-disabled")).not.toBe(
    "true",
  )
})

it("while a copy is chosen, More options cannot be closed, and stays open even after switching away", async () => {
  await start()
  const more = () => button("More options")
  const copy = () => screen.getByRole("checkbox", { name: "Debug a copy" })
  fireEvent.click(copy())
  expect(more().getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(more())
  fireEvent.click(copy())
  expect(more().getAttribute("aria-expanded")).toBe("true")
  expect(copy()).toBeTruthy()
  fireEvent.click(more())
  expect(more().getAttribute("aria-expanded")).toBe("false")
})

it("the list's Debug containers column is hidden at first and shows the remaining count when chosen", async () => {
  const fake = fakeApi()
  const base = fake.api.listResources
  fake.api.listResources = async (connectionId, kind, ...rest) => {
    const table = await base(connectionId, kind, ...rest)
    const object = {
      ...POD,
      spec: {
        ...POD.spec,
        ephemeralContainers: [{ name: "debugger-abcde", image: "busybox" }],
      },
      status: {
        ephemeralContainerStatuses: [
          { name: "debugger-abcde", state: { running: {} } },
        ],
      },
    }
    return kind.plural === "pods"
      ? { ...table, rows: table.rows.map((row) => ({ ...row, object })) }
      : table
  }
  await openCluster(fake.api)
  const header = () =>
    screen.queryByRole("columnheader", { name: "Debug containers" })
  expect(header()).toBeNull()
  press("Display")
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Debug containers" }),
  )
  expect(header()).toBeTruthy()
  expect(screen.getAllByText("1 (1 running)").length).toBeGreaterThan(0)
})

it("Read-only keeps the copy with delete disabled; Writable allows delete and says closing does not remove it", async () => {
  const fake = await start()
  const name = await createCopy(fake)
  act(() => fake.readOnly.set({ c1: { kind: "readOnly" } }))
  act(() =>
    fake.terminals.emit({ kind: "end", error: "read-only mode was turned on" }),
  )
  expect(
    screen.getByText(
      /It stays when you close the cluster tab\. Delete it now\?/,
    ),
  ).toBeTruthy()
  const remove = button(`Delete the copy ${name}`)
  expect(remove.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(remove)
  expect(fake.deleted).toEqual([])
  act(() =>
    fake.readOnly.set({
      c1: { kind: "writable", scope: { kind: "all" }, until: null },
    }),
  )
  expect(
    screen.getByText(/It stays when you close the cluster tab/),
  ).toBeTruthy()
  press(`Delete the copy ${name}`)
  await waitFor(() => expect(fake.deleted).toHaveLength(1))
  // Rust removed it first, so do not ask to remove it.
  expect(fake.temporaryPods.released).toEqual([])
})

it("defaults to the first registered image, suggests the others, and a typed value survives closing the pane", async () => {
  const fake = fakeApi()
  const { store } = fakeSettings(async () => ({
    ...DEFAULT_SETTINGS,
    debugImages: ["nicolaka/netshoot", "alpine"],
  }))
  await openCluster(fake.api, store)
  await openTerminal()
  press("Debug…")
  const image = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "Image" })
  expect(image().placeholder).toBe("nicolaka/netshoot")
  press("Use image alpine")
  expect(image().value).toBe("alpine")
  expect(document.activeElement).toBe(image())
  fireEvent.change(image(), { target: { value: "my/tools:2" } })
  press("Close")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await openTerminal()
  press("Debug…")
  expect(image().value).toBe("my/tools:2")
})

it("Containers row shows target and persistence, goes to Terminal Attach if running, and keeps choice while connected", async () => {
  const fake = fakeApi()
  await openDebug(fake, {
    ...POD,
    spec: {
      ...POD.spec,
      ephemeralContainers: [
        {
          name: "debugger-abcde",
          image: "busybox",
          targetContainerName: "app",
        },
      ],
    },
    status: {
      phase: "Running",
      ephemeralContainerStatuses: [
        {
          name: "debugger-abcde",
          state: { running: { startedAt: "2026-12-23T00:00:00Z" } },
        },
      ],
    },
  })
  await openCluster(fake.api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  // Switching tabs returns the row to the closed state.
  const openRow = async () => {
    const cell = await screen.findByRole("cell", {
      name: /debugger-abcde \(ephemeral\)/,
    })
    fireEvent.click(
      within(cell.closest("tr") as HTMLElement).getByRole("button"),
    )
  }
  await openRow()
  expect(screen.getByText("Target container")).toBeTruthy()
  expect(
    screen.getByText(/stays in the pod until the pod is recreated/),
  ).toBeTruthy()
  const attach = "Open in Terminal: debugger-abcde (ephemeral)"
  press(attach)
  const container = () =>
    screen.getByRole<HTMLSelectElement>("combobox", { name: "Container" })
  expect(container().value).toBe("debugger-abcde")

  fireEvent.change(container(), { target: { value: "app" } })
  press("Shell")
  await act(async () => {})
  act(() => fake.terminals.emit(connected()))
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  await openRow()
  press(attach)
  expect(container().value).toBe("app")
})
