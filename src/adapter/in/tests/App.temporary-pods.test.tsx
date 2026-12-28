import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { PROGRESS_FAST_MS } from "@/adapter/in/hooks/useProgress"
import {
  fakeApi,
  fakeSettings,
  last,
  manifestText,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { emptyCluster } from "@/domain/saved-cluster"
import { DEFAULT_SETTINGS } from "@/domain/settings"
import { TEMPORARY_LABEL } from "@/domain/temporary-pod"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

type Fake = ReturnType<typeof fakeApi>

const button = (name: string | RegExp) =>
  screen.getByRole<HTMLButtonElement>("button", { name })
const press = (name: string | RegExp) => fireEvent.click(button(name))
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name }), {
    target: { value },
  })
const connected = {
  kind: "connected" as const,
  container: "shell",
  input: true,
  stdinOnce: false,
}

// Makes a created Pod readable by its name.
function serve(fake: Fake, objects: Record<string, object> = {}) {
  const { getResource } = fake.api
  fake.api.getResource = async (connectionId, target) => {
    if (objects[target.kind.kind]) return objects[target.kind.kind]
    if (!/^run-/.test(target.name)) return getResource(connectionId, target)
    return {
      ...(fake.temporaryPods.created[0] as object),
      status: { phase: "Running" },
    }
  }
}

async function openTool() {
  // Also search hidden elements so it can be pressed from the list below the detail pane.
  fireEvent.click(
    screen.getByRole("button", { name: "More ways to create", hidden: true }),
  )
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /Run Temporary Pod…/ }),
  )
  await screen.findByRole("heading", { name: "Run Temporary Pod" })
}

it("creates a temporary Pod from fields and YAML, connects via Attach, and on close deletes it by uid", async () => {
  const fake = fakeApi()
  serve(fake)
  const { store, saved } = fakeSettings()
  await openCluster(fake.api, store)
  await openTool()
  expect(screen.getByText(/It stops 8 hours after it starts/)).toBeTruthy()
  type("Image", "alpine")
  type("Command", `sh -c "echo hi"`)
  type("ServiceAccount", "worker")
  type("Environment from", "settings")
  press("Add")
  fireEvent.change(
    screen.getByRole("combobox", { name: "Kind of the environment source" }),
    { target: { value: "Secret" } },
  )
  type("Environment from", "token")
  press("Add")
  // The fields rewrite the YAML. The YAML is the only body.
  for (const line of ["image: alpine", "serviceAccountName: worker"])
    expect(manifestText()).toContain(line)
  expect(
    screen.getByText(/^Create pod run-[a-z0-9]{5} in namespace \S+ on dev/),
  ).toBeTruthy()

  press("Create and connect")
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(1))
  expect(fake.temporaryPods.purposes).toEqual(["run"])
  const manifest = fake.temporaryPods.created[0] as {
    metadata: { name: string; namespace: string; labels: object }
    spec: { activeDeadlineSeconds: number; containers: object[] }
  }
  const { name, namespace } = manifest.metadata
  expect(manifest.metadata.labels).toEqual({ [TEMPORARY_LABEL]: "run" })
  expect(manifest.spec.activeDeadlineSeconds).toBeGreaterThan(0)
  expect(manifest.spec.containers[0]).toMatchObject({
    image: "alpine",
    command: ["sh", "-c", "echo hi"],
    envFrom: [
      { configMapRef: { name: "settings" } },
      { secretRef: { name: "token" } },
    ],
  })
  expect(fake.terminals.opened[0]).toMatchObject({
    namespace,
    pod: name,
    container: "shell",
    mode: { kind: "temporary", uid: "uid-of-copy", attach: true },
  })
  // The Pod's Terminal tab opens, and the terminal has not been reopened.
  expect(await screen.findByRole("heading", { name })).toBeTruthy()
  act(() => fake.terminals.emit(connected))
  expect(
    await screen.findByText(
      new RegExp(`^Attached to shell of the temporary pod ${name}\\. If no`),
    ),
  ).toBeTruthy()
  expect(fake.terminals.closed).toBe(0)
  // Keep the created Pod in the per-target settings.
  await waitFor(() =>
    expect(last(saved)?.clusters[0]?.temporaryPods).toEqual([
      { namespace, name, uid: "uid-of-copy" },
    ]),
  )

  // The question to close the pane names the Pod that will be deleted.
  press("Close")
  const question = screen.getByRole("alert")
  expect(question.textContent).toContain(
    `Close the terminal session and delete the temporary pod ${name}?`,
  )
  fireEvent.click(within(question).getByRole("button", { name: "Close" }))
  await waitFor(() =>
    expect(fake.deleted).toEqual([
      { namespace, name, uid: "uid-of-copy", force: false },
    ]),
  )
  expect(fake.temporaryPods.released).toEqual([1])
  await waitFor(() => expect(last(saved)?.clusters).toEqual([]))
})

it("if the command exits or the connection drops, shows the name without deleting and allows reconnecting", async () => {
  const fake = fakeApi()
  serve(fake)
  await openCluster(fake.api)
  await openTool()
  press("Create and connect")
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(1))
  const { pod } = fake.terminals.opened[0]
  act(() => fake.terminals.emit(connected))
  act(() => fake.terminals.emit({ kind: "end", error: "connection lost" }))
  expect(
    await screen.findByText(new RegExp(`The temporary pod ${pod} is still in`)),
  ).toBeTruthy()
  press(`Attach to ${pod}`)
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(2))
  expect(fake.terminals.opened[1].mode).toMatchObject({ attach: true })
  act(() => fake.terminals.emit({ kind: "end", error: null, exited: true }))
  expect(fake.deleted).toEqual([])
  expect(button(`Delete the pod ${pod}`)).toBeTruthy()

  // Connect, press Disconnect to delete, and write to the status line that it was deleted.
  press(`Attach to ${pod}`)
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(3))
  act(() => fake.terminals.emit(connected))
  press("Disconnect")
  expect(
    await screen.findByText(
      new RegExp(`^Session ended\\. The pod ${pod} was deleted`),
    ),
  ).toBeTruthy()
  expect(fake.deleted).toHaveLength(1)
})

it("closing the tool while creation is pending does not connect and leaves only the name in the tab", async () => {
  const fake = fakeApi()
  serve(fake)
  const { next } = fake.temporaryPods
  let answer = () => {}
  fake.temporaryPods.next = (manifest) =>
    new Promise((resolve) => {
      answer = () => void next(manifest).then(resolve)
    })
  await openCluster(fake.api)
  await openTool()
  press("Create and connect")
  expect(await screen.findByText("Creating the pod…")).toBeTruthy()
  press("Close")
  await waitFor(() =>
    expect(
      screen.queryByRole("heading", { name: "Run Temporary Pod" }),
    ).toBeNull(),
  )
  await act(async () => answer())
  expect(fake.terminals.opened).toEqual([])
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(screen.getByText(/The temporary pod run-\S+ is still in/)).toBeTruthy()
})

it("creating with the detail pane open shows only the result row without replacing the pane", async () => {
  const fake = fakeApi()
  serve(fake)
  await openCluster(fake.api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByRole("heading", { name: "pods-1" })
  await openTool()
  press("Create and connect")
  expect(
    await screen.findByText(/^Created temporary pod run-\S+ in \S+\. Open it/),
  ).toBeTruthy()
  expect(screen.getByRole("heading", { name: "pods-1" })).toBeTruthy()
  expect(fake.terminals.opened).toEqual([])
})

it("even after other resources were opened and closed, connects to the created Pod and does not delete it", async () => {
  const fake = fakeApi()
  serve(fake)
  await openCluster(fake.api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByRole("heading", { name: "pods-1" })
  press("Close")
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "pods-1" })).toBeNull(),
  )
  await openTool()
  press("Create and connect")
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(1))
  await act(async () => fake.terminals.emit(connected))
  expect(
    await screen.findByText(/^Attached to shell of the temporary pod run-/),
  ).toBeTruthy()
  expect(fake.terminals.closed).toBe(0)
})

it("removing the marker or deadline from the YAML shows a reason and does not create", async () => {
  const fake = fakeApi()
  await openCluster(fake.api)
  await openTool()
  const written = manifestText()
  for (const [line, reason] of [
    [/\n.*activeDeadlineSeconds.*/, /Keep spec.activeDeadlineSeconds/],
    [/: run\n/, /Keep the label/],
  ] as const) {
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: { value: written.replace(line, "\n") },
    })
    const create = button("Create and connect")
    expect(create.getAttribute("aria-disabled")).toBe("true")
    expect(
      document.getElementById(create.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toMatch(reason)
    fireEvent.click(create)
  }
  expect(fake.temporaryPods.created).toEqual([])
})

it.each([
  ["both kinds of quotes", `echo 'x' "y"`],
  ["a line break", "echo a\nls"],
])("editing the Command field keeps an argument with %s", async (_, script) => {
  const fake = fakeApi()
  serve(fake)
  await openCluster(fake.api)
  await openTool()
  type(
    "Manifest",
    manifestText().replace(
      /( *)- sh\n/,
      (line, indent) =>
        `${line}${indent}- -c\n${indent}- ${JSON.stringify(script)}\n`,
    ),
  )
  const command = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Command",
  })
  // WebKit without field-sizing takes the height from rows.
  expect(command.rows).toBe(script.split("\n").length)
  type("Command", `${command.value} z`)
  press("Create and connect")
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(1))
  expect(fake.temporaryPods.created[0]).toMatchObject({
    spec: { containers: [{ command: ["sh", "-c", script, "z"] }] },
  })
})

it("Enter that commits an IME conversion does not add an environment source", async () => {
  const fake = fakeApi()
  await openCluster(fake.api)
  await openTool()
  type("Environment from", "settings")
  const input = screen.getByRole("textbox", { name: "Environment from" })
  const row = () =>
    screen.queryByRole("button", { name: "Remove ConfigMap settings" })
  fireEvent.keyDown(input, { key: "Enter", isComposing: true })
  expect(row()).toBeNull()
  // WebKit ends the conversion with isComposing false and keyCode 229.
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })
  expect(row()).toBeNull()
  fireEvent.keyDown(input, { key: "Enter" })
  expect(row()).toBeTruthy()
})

const NODE = {
  apiVersion: "v1",
  kind: "Node",
  metadata: { name: "nodes-1", uid: "uid-of-node", labels: {} },
  spec: {},
  status: {},
}

async function openNodeTerminal(fake: Fake) {
  serve(fake, { Node: NODE })
  fireEvent.click(button("Nodes"))
  fireEvent.click(await screen.findByRole("cell", { name: "nodes-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Terminal" }))
}

it("a Node's Terminal shows the contents, creates a Pod, connects and deletes on exit; others' Pods cannot be deleted", async () => {
  const fake = fakeApi()
  const asked: unknown[] = []
  fake.api.readObjects = async (_connectionId, kind, options) => {
    if (options.labelSelector?.includes(TEMPORARY_LABEL)) asked.push(options)
    const other = {
      key: "uid-other",
      name: "nodes-1-shell-other",
      namespace: "ops",
      cells: [],
      object: { metadata: { uid: "uid-other" } },
    }
    return {
      kind: "read",
      readAt: 0,
      table: {
        columns: [],
        rows: kind.kind === "Pod" && options.labelSelector ? [other] : [],
        truncated: false,
      } as never,
    }
  }
  await openCluster(fake.api)
  await openNodeTerminal(fake)
  expect(asked[0]).toMatchObject({
    labelSelector: `${TEMPORARY_LABEL}=node-shell`,
    fieldSelector: "spec.nodeName=nodes-1",
  })
  expect(
    await screen.findByText(
      /nodes-1-shell-other .* cannot confirm that this app created it/,
    ),
  ).toBeTruthy()
  expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull()

  type("Namespace", "ops")
  fireEvent.change(screen.getByRole("combobox", { name: "Access" }), {
    target: { value: "general" },
  })
  expect(screen.getByText(/hostPID: true/)).toBeTruthy()
  press("Create and connect")
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(1))
  expect(fake.temporaryPods.purposes).toEqual(["node-shell"])
  const { pod, namespace, mode } = fake.terminals.opened[0]
  expect(namespace).toBe("ops")
  expect(mode).toEqual({ kind: "temporary", uid: "uid-of-copy" })
  act(() => fake.terminals.emit(connected))
  expect(
    await screen.findByText(new RegExp(`Shell in the node shell pod ${pod}`)),
  ).toBeTruthy()
  act(() => fake.terminals.emit({ kind: "end", error: null, exited: true }))
  await waitFor(() =>
    expect(fake.deleted).toEqual([
      { namespace: "ops", name: pod, uid: "uid-of-copy", force: false },
    ]),
  )
  // Can return to the create screen. The pressed button is removed, so move focus to the first
  // field.
  press("New shell…")
  expect(button("Create and connect")).toBeTruthy()
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Image" }),
  )
})

it("while a Node Pod is being created, a leftover shell Pod cannot be opened, and can be again after the new one ends", async () => {
  const fake = fakeApi()
  const { next } = fake.temporaryPods
  let answer = () => {}
  // Each Pod gets its own uid, and only the second response is held.
  fake.temporaryPods.next = async (manifest) => {
    const count = fake.temporaryPods.created.length
    if (count === 2)
      await new Promise<void>((resolve) => {
        answer = resolve
      })
    const made = await next(manifest)
    const { metadata } = manifest as { metadata: object }
    const object = {
      ...(manifest as object),
      metadata: { ...metadata, uid: `uid-${count}` },
    }
    return { ...made, outcome: { kind: "done", warnings: [], object } }
  }
  await openCluster(fake.api)
  await openNodeTerminal(fake)
  press("Create and connect")
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(1))
  const first = fake.terminals.opened[0].pod
  act(() => fake.terminals.emit(connected))
  act(() => fake.terminals.emit({ kind: "end", error: "connection lost" }))
  press("New shell…")
  const open = `Open a shell in ${first}`
  expect(button(open)).toBeTruthy()

  press("Create and connect")
  expect(
    await screen.findByText(/^Creating the node shell pod nodes-1-shell-/),
  ).toBeTruthy()
  expect(screen.queryByRole("button", { name: open })).toBeNull()
  expect(button(`Delete the pod ${first}`)).toBeTruthy()

  await act(async () => answer())
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(2))
  const { pod, mode } = fake.terminals.opened[1]
  expect(mode).toMatchObject({ uid: "uid-2" })
  act(() => fake.terminals.emit(connected))
  act(() => fake.terminals.emit({ kind: "end", error: null, exited: true }))
  await waitFor(() =>
    expect(fake.deleted.map(({ name }) => name)).toEqual([pod]),
  )
  expect(button(open)).toBeTruthy()
})

it("moving a Node terminal to the bottom dock names the tab after the Node, not the intermediate Pod", async () => {
  const fake = fakeApi()
  await openCluster(fake.api)
  await openNodeTerminal(fake)
  type("Namespace", "ops")
  press("Create and connect")
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(1))
  act(() => fake.terminals.emit(connected))
  press("Move to bottom panel")
  expect(
    await screen.findByRole("tab", { name: "Terminal: node nodes-1" }),
  ).toBeTruthy()
})

it("after deleting a debug Pod, it is not listed as a Pod of unknown ownership even before re-reading", async () => {
  const fake = fakeApi()
  const { readObjects } = fake.api
  fake.api.readObjects = async (connectionId, kind, options) => {
    if (!options.labelSelector?.includes(TEMPORARY_LABEL))
      return readObjects(connectionId, kind, options)
    const { metadata } = (fake.temporaryPods.created[0] ?? {}) as {
      metadata?: { name: string; namespace: string }
    }
    return {
      kind: "read",
      readAt: 0,
      table: {
        columns: [],
        rows: metadata
          ? [
              {
                ...metadata,
                key: "uid-of-copy",
                cells: [],
                object: { metadata: { uid: "uid-of-copy" } },
              },
            ]
          : [],
        truncated: false,
      } as never,
    }
  }
  await openCluster(fake.api)
  await openNodeTerminal(fake)
  press("Create and connect")
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(1))
  act(() => fake.terminals.emit(connected))
  // On return, read the list including your own Pod.
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  await act(async () => {})
  press("Disconnect")
  await waitFor(() => expect(fake.deleted).toHaveLength(1))
  await act(async () => {})
  press("New shell…")
  expect(button("Create and connect")).toBeTruthy()
  expect(screen.queryByText(/cannot confirm that this app/)).toBeNull()
})

it("without permission to create, delete and attach Pods in the namespace, shows why; Refresh asks again", async () => {
  const fake = fakeApi()
  let verbs = ["list"]
  const asked: (string | null)[] = []
  fake.api.ownRules = async (_connectionId, namespace) => {
    asked.push(namespace)
    const all = { apiGroups: [""], resourceNames: [] }
    return {
      kind: "read",
      readAt: Date.now(),
      incomplete: false,
      rules: [
        { ...all, verbs: ["*"], resources: ["pods"] },
        { ...all, verbs, resources: ["pods/exec"] },
      ],
    }
  }
  await openCluster(fake.api)
  await openNodeTerminal(fake)
  type("Namespace", "ops")
  const create = button("Create and connect")
  await waitFor(() =>
    expect(
      document.getElementById(create.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toContain("You are not allowed to get pods/exec in"),
  )
  expect(asked).toContain("ops")
  expect(create.getAttribute("aria-disabled")).toBe("true")
  press("Create and connect")
  expect(fake.temporaryPods.created).toEqual([])

  verbs = ["*"]
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Refresh" }),
  )
  await waitFor(() =>
    expect(button("Create and connect").getAttribute("aria-disabled")).not.toBe(
      "true",
    ),
  )
})

it("if Pods cannot be read across namespaces, reads only known namespaces and states the scope", async () => {
  const fake = fakeApi()
  const read: (string | undefined)[] = []
  const { readObjects } = fake.api
  fake.api.readObjects = async (connectionId, kind, options) => {
    if (!options.labelSelector?.includes(TEMPORARY_LABEL))
      return readObjects(connectionId, kind, options)
    read.push(options.namespace)
    return options.namespace === undefined
      ? { kind: "refused", code: 403, error: "forbidden", retryable: false }
      : {
          kind: "read",
          readAt: 0,
          table: { columns: [], rows: [], truncated: false } as never,
        }
  }
  await openCluster(fake.api)
  await openNodeTerminal(fake)
  expect(
    await screen.findByText(
      /^You are not allowed to list pods in all namespaces, so only default was checked/,
    ),
  ).toBeTruthy()
  expect(read).toEqual([undefined, "default"])
})

it("cannot create a Node Pod in a Read-only tab", async () => {
  const fake = fakeApi()
  await openCluster(fake.api, undefined, undefined, { writable: false })
  await openNodeTerminal(fake)
  expect(button("Create and connect").getAttribute("aria-disabled")).toBe(
    "true",
  )
  press("Create and connect")
  expect(fake.temporaryPods.created).toEqual([])
})

const DEPLOYMENT = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "deployments-1", namespace: "shop", uid: "uid-d" },
  spec: {
    selector: { matchLabels: { app: "web" } },
    template: {
      metadata: { labels: { app: "web" } },
      spec: { containers: [{ name: "app", image: "web:1" }] },
    },
  },
}

it("creates a trial Pod from an unsaved template, shows stages and keeps unsaved edits", async () => {
  const fake = fakeApi()
  serve(fake, { Deployment: DEPLOYMENT })
  let restarted = false
  let refused = false
  const { readObject } = fake.api
  fake.api.readObject = async (connectionId, target, fields) =>
    target.kind.kind === "Pod" && refused
      ? { kind: "refused", code: 403, error: "forbidden", retryable: false }
      : target.kind.kind === "Pod"
        ? {
            kind: "read",
            readAt: Date.parse("2026-12-23T00:00:09Z"),
            object: {
              metadata: {
                name: target.name,
                uid: "uid-of-copy",
                creationTimestamp: "2026-12-23T00:00:00Z",
              },
              spec: { containers: [{ name: "app" }] },
              status: {
                phase: "Pending",
                conditions: [
                  {
                    type: "PodScheduled",
                    status: "True",
                    lastTransitionTime: "2026-12-23T00:00:01Z",
                  },
                ],
                containerStatuses: [
                  {
                    name: "app",
                    restartCount: restarted ? 1 : 0,
                    state: { waiting: { reason: "ErrImagePull" } },
                    lastState: restarted ? { terminated: { exitCode: 1 } } : {},
                  },
                ],
              },
            },
          }
        : readObject(connectionId, target, fields)
  await openCluster(fake.api)
  press("Deployments")
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace("web:1", "web:2") },
  })
  press("More")
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /Try in a temporary pod…/ }),
  )
  await screen.findByRole("heading", { name: "Try in a temporary pod" })
  expect(screen.getByText(/connect to databases and queues/)).toBeTruthy()
  expect(screen.getByText(/NetworkPolicies, PodDisruptionBudgets/)).toBeTruthy()
  expect(screen.getByRole("list", { name: "Effects of saving" })).toBeTruthy()

  // Show the body to be sent before creating.
  const manifest = screen.getByText(/activeDeadlineSeconds/).textContent
  expect(manifest).toContain(`${TEMPORARY_LABEL}: trial`)
  expect(manifest).toContain("image: web:2")

  // Advance the time until the status re-read.
  vi.useFakeTimers({ shouldAdvanceTime: true })
  press("Create the trial pod")
  await waitFor(() => expect(fake.temporaryPods.created).toHaveLength(1))
  expect(fake.temporaryPods.purposes).toEqual(["trial"])
  expect(fake.temporaryPods.created[0]).toMatchObject({
    metadata: { labels: { [TEMPORARY_LABEL]: "trial" } },
    spec: { containers: [{ image: "web:2" }] },
  })
  expect(
    await screen.findByText("Waiting for the trial pod: Start: app"),
  ).toBeTruthy()
  // The create button is at the bottom of a long screen, so move to the stages and logs that appear
  // above.
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: /^Trial pod / }),
  )
  expect(
    screen.getByRole("row", { name: /Start: app.*ErrImagePull/ }),
  ).toBeTruthy()
  // If it crashed and restarted, the previous run's logs can be read too. Read modes that do not
  // apply are not offered.
  const range = screen.getByRole("combobox", { name: "Log range" })
  const readings = () =>
    within(range)
      .getAllByRole("option")
      .map(({ textContent }) => textContent)
  expect(readings()).toEqual(["Latest", "Previous run (no restarts)"])
  restarted = true
  await act(() => vi.advanceTimersByTimeAsync(PROGRESS_FAST_MS))
  await waitFor(() => expect(readings()).toEqual(["Latest", "Previous run"]))
  fireEvent.change(range, { target: { value: "previous" } })
  expect((range as HTMLSelectElement).value).toBe("previous")
  // While unreadable, add the reason. The result row remains even when the screen is closed.
  refused = true
  await act(() => vi.advanceTimersByTimeAsync(PROGRESS_FAST_MS))
  expect((await screen.findByText("Still waiting")).textContent).toContain(
    "Forbidden",
  )
  press("Back to Deployment deployments-1")
  expect(screen.getByText("Still waiting")).toBeTruthy()
  await act(() => vi.advanceTimersByTimeAsync(11 * 60_000))
  const stopped = screen.getByText(/^No change for 10 minutes/)
  expect(stopped.textContent).toContain("Forbidden")
  // Pressing removes the button itself, so move focus to the title.
  refused = false
  press("Check again")
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "deployments-1" }),
  )
  press("More")
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /Try in a temporary pod…/ }),
  )
  expect(
    await screen.findByText("Waiting for the trial pod: Start: app"),
  ).toBeTruthy()

  // The terminal is not connected. It can be deleted from the row.
  expect(fake.terminals.opened).toEqual([])
  press(/^Delete the pod deployments-1-trial-/)
  expect(
    await screen.findByText(
      /The trial pod deployments-1-trial-\S+ was deleted/,
    ),
  ).toBeTruthy()
  expect(fake.deleted).toHaveLength(1)

  press("Back to Deployment deployments-1")
  expect(manifestText()).toContain("web:2")
})

it("lists only leftover Pods whose uid matches, and removes them from settings once deleted", async () => {
  const fake = fakeApi()
  const { readObject } = fake.api
  const reads: string[] = []
  fake.api.readObject = async (connectionId, target, fields) => {
    if (target.kind.kind !== "Pod")
      return readObject(connectionId, target, fields)
    reads.push(target.name)
    return {
      kind: "read",
      readAt: 0,
      object: {
        metadata: {
          uid: target.name === "run-mine" ? "u1" : "someone-else",
          labels: { [TEMPORARY_LABEL]: "run" },
        },
        spec: { containers: [{ name: "shell" }] },
      },
    }
  }
  // The target key matches the value of the fake connection.
  const opened = await fake.api.connect(
    { kind: "default" } as never,
    "dev",
    {} as never,
  )
  if (opened.kind !== "connected") throw "should be able to connect"
  const { store, saved } = fakeSettings(async () => ({
    ...DEFAULT_SETTINGS,
    clusters: [
      {
        ...emptyCluster(opened.connection),
        temporaryPods: [
          { namespace: "shop", name: "run-mine", uid: "u1" },
          { namespace: "shop", name: "run-other", uid: "u2" },
        ],
      },
    ],
  }))
  await openCluster(fake.api, store)
  expect(
    await screen.findByText(
      /The temporary pod run-mine from an earlier session is still in namespace shop .* Delete it now\?/,
    ),
  ).toBeTruthy()
  expect(screen.queryByText(/run-other/)).toBeNull()
  expect(reads.sort()).toEqual(["run-mine", "run-other"])
  press("Delete the pod run-mine")
  await waitFor(() =>
    expect(fake.deleted).toEqual([
      { namespace: "shop", name: "run-mine", uid: "u1", force: false },
    ]),
  )
  await waitFor(() => expect(last(saved)?.clusters).toEqual([]))
})

it("if Attach permission is found missing, shows the reason before creating a Pod", async () => {
  const fake = fakeApi()
  const { reviewAccess } = fake.api
  let answer = () => {}
  const held = new Promise<void>((resolve) => {
    answer = resolve
  })
  fake.api.reviewAccess = async (connectionId, question) => {
    if (question.subresource === "attach") await held
    const outcome = await reviewAccess(connectionId, question)
    return question.subresource === "attach" && outcome.kind === "read"
      ? { ...outcome, allowed: false }
      : outcome
  }
  await openCluster(fake.api)
  await openTool()
  press("Create and connect")
  // Until the answer arrives, show that it is checking and do not allow pressing again.
  expect(screen.getByText("Checking access…")).toBeTruthy()
  expect(button("Create and connect").getAttribute("aria-disabled")).toBe(
    "true",
  )
  await act(async () => answer())
  expect(
    await screen.findByText(
      /^Nothing was created\. You are not allowed to get pods\/attach/,
    ),
  ).toBeTruthy()
  expect(fake.temporaryPods.created).toEqual([])
})
