import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  fakeApi,
  logLines,
  MAP,
  manifestText,
  nextFrame,
  openCluster,
  openPod,
  reviewAndSave,
} from "@/adapter/in/tests/fake-cluster-api"
import { WIDGET } from "@/domain/tests/kind-definitions"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
vi.mock(
  "@/adapter/in/ui/diff-viewer",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  // Do not carry replacements such as matchMedia over to later tests.
  vi.unstubAllGlobals()
})

it("editing and saving YAML replaces with the resourceVersion from when it was read", async () => {
  const { api, applied, listed } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))

  // managedFields are not shown. Unsafe settings appear as findings.
  expect(manifestText()).toContain("image: nginx:latest")
  expect(manifestText()).not.toContain("managedFields")
  expect(screen.getByRole("list", { name: "Problems" }).textContent).toContain(
    "The image tag is missing or latest",
  )
  const save = screen.getByRole<HTMLButtonElement>("button", {
    name: "Review and save",
  })
  expect(save.disabled).toBe(true)

  // Pin the image and remove the resourceVersion line.
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: {
      value: manifestText()
        .replace("nginx:latest", "nginx:1.27")
        .replace('  resourceVersion: "7"\n', ""),
    },
  })
  expect(screen.queryByRole("list", { name: "Problems" })).toBeNull()
  // If the replacement misses and "7" stays in the body, it succeeds without going through the
  // re-attach path, so check it is gone.
  expect(manifestText()).not.toContain("resourceVersion")
  fireEvent.click(save)
  // The body cannot be changed while checking, because edits made meanwhile would be lost by the
  // result.
  const editor = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" })
  expect(editor().readOnly).toBe(true)

  // Read the changed fields and diff on the confirmation screen, then save. Checking alone does not
  // save.
  await screen.findByRole("heading", { name: "1 field changed" })
  const diff = await screen.findByRole("region", { name: "Diff" })
  expect(diff.textContent).toContain("image: nginx:latest")
  expect(diff.textContent).toContain("image: nginx:1.27")
  expect(applied).toEqual([])
  fireEvent.click(screen.getByRole("button", { name: "Save" }))

  await waitFor(() => expect(applied).toHaveLength(1))
  expect(applied[0].mode).toBe("update")
  expect(applied[0].manifest).toMatchObject({
    kind: "Pod",
    metadata: { name: "pods-1", resourceVersion: "7" },
    spec: { containers: [{ name: "app", image: "nginx:1.27" }] },
  })
  // After saving, the body has the new resourceVersion and the list is re-read.
  await waitFor(() => expect(manifestText()).toContain('resourceVersion: "8"'))
  expect(save.disabled).toBe(true)
  expect(editor().readOnly).toBe(false)
  expect(listed.filter((entry) => entry === "c1:pods")).toHaveLength(2)
})

it("while there is a syntax error it cannot be saved, and the findings are shown", async () => {
  const { api, applied } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))

  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: "kind: Pod\nmetadata: [oops\n" },
  })

  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Review and save" })
      .disabled,
  ).toBe(true)
  expect(screen.getByRole("list", { name: "Problems" }).textContent).toMatch(
    /Ln \d+, Col \d+: /,
  )
  expect(applied).toEqual([])
  // Even with errors, the original body can be restored.
  fireEvent.click(screen.getByRole("button", { name: "Revert" }))
  expect(manifestText()).toContain("image: nginx:latest")
})

it("closing with unsaved edits asks whether they may be discarded", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: `${manifestText()}# edited\n` },
  })

  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(screen.getByRole("alert").textContent).toContain(
    "Discard unsaved changes?",
  )
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }))
  expect(screen.queryByRole("alert")).toBeNull()
  expect(manifestText()).toContain("# edited")

  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  fireEvent.click(screen.getByRole("button", { name: "Discard" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

it("a resource can be added by writing a manifest from New", async () => {
  const { api, applied, listed } = fakeApi()
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "New" }))
  const pane = await screen.findByRole("dialog")
  expect(pane.textContent).toContain("New Pod")
  // The template has an empty name, so it cannot be created until written. It includes spec so that
  // writing just the name suffices.
  expect(manifestText()).toContain("kind: Pod")
  expect(manifestText()).toContain("image: nginx:1.27")
  const create = screen.getByRole<HTMLButtonElement>("button", {
    name: "Create",
  })
  expect(create.disabled).toBe(true)

  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace('name: ""', "name: web") },
  })
  fireEvent.click(create)

  // Open what was created in the detail pane.
  await waitFor(() =>
    expect(screen.getByRole("dialog").textContent).toContain("Pod in default"),
  )
  expect(screen.getByRole("dialog").textContent).toContain("web")
  expect(applied).toEqual([
    {
      mode: "create",
      manifest: {
        apiVersion: "v1",
        kind: "Pod",
        metadata: { name: "web", namespace: "default" },
        spec: { containers: [{ name: "main", image: "nginx:1.27" }] },
      },
    },
  ])
  expect(listed.filter((entry) => entry === "c1:pods")).toHaveLength(2)
})

it("discarding during creation and rewriting with New does not close the new draft pane when the old one finishes", async () => {
  const { api } = fakeApi()
  let finish: () => void = () => {}
  // A cluster with slow responses.
  api.applyManifest = (_connectionId, manifest) =>
    new Promise((resolve) => {
      finish = () => resolve({ kind: "done", warnings: [], object: manifest })
    })
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "New" }))
  await screen.findByRole("dialog")
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace('name: ""', "name: web") },
  })
  fireEvent.click(screen.getByRole("button", { name: "Create" }))
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  // The sent body cannot be canceled even by closing, so it does not ask about discarding.
  const question = screen.getByRole("alert")
  expect(question.textContent).toContain(
    "The save in progress still completes if you close. Close the pane?",
  )
  fireEvent.click(within(question).getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(screen.getByRole("button", { name: "New" }))
  await screen.findByRole("dialog")

  await act(async () => finish())

  await expect(
    waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), {
      timeout: 300,
    }),
  ).rejects.toThrow()
})

it("creating a kind different from the list still opens the created object in the detail pane", async () => {
  const { api, applied } = fakeApi()
  await openCluster(api)

  // From the Pods list, write and create a Deployment.
  fireEvent.click(screen.getByRole("button", { name: "New" }))
  await screen.findByRole("dialog")
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: {
      value: [
        "apiVersion: apps/v1",
        "kind: Deployment",
        "metadata:",
        "  name: web",
        "  namespace: prod",
        "",
      ].join("\n"),
    },
  })
  fireEvent.click(screen.getByRole("button", { name: "Create" }))

  await waitFor(() =>
    expect(screen.getByRole("dialog").textContent).toContain(
      "Deployment in prod",
    ),
  )
  expect(applied).toHaveLength(1)
})

it.each([
  ["a kind not read", "example.com/v1", "Widget"],
  [
    "a kind with a built-in name but a different group",
    "example.com/v1",
    "Deployment",
  ],
])(
  "creating %s closes without opening the detail pane and re-reads the list",
  async (_, apiVersion, kind) => {
    const { api, applied, listed } = fakeApi()
    await openCluster(api)

    fireEvent.click(screen.getByRole("button", { name: "New" }))
    await screen.findByRole("dialog")
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: {
        value: [
          `apiVersion: ${apiVersion}`,
          `kind: ${kind}`,
          "metadata:",
          "  name: web",
          "  namespace: default",
          "",
        ].join("\n"),
      },
    })
    fireEvent.click(screen.getByRole("button", { name: "Create" }))

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(applied).toHaveLength(1)
    expect(listed.filter((entry) => entry === "c1:pods")).toHaveLength(2)
  },
)

it("the list of problems shows severity in words as well as color", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))

  const problems = () =>
    screen
      .getAllByRole("listitem")
      .filter((item) => item.closest('[aria-label="Problems"]'))
      .map((item) => item.textContent)
  expect(problems()).toContainEqual(
    expect.stringMatching(/^Hint at Ln \d+, Col \d+: The image tag is missing/),
  )
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: "kind: Pod\nmetadata: [oops\n" },
  })
  expect(problems()).toContainEqual(expect.stringMatching(/^Error at Ln /))
})

it("Refresh can be pressed while editing, keeping characters typed while waiting and the edits", async () => {
  const { api } = fakeApi()
  const baseGet = api.getResource
  let hold = false
  let finish: () => void = () => {}
  api.getResource = (connectionId, target) =>
    hold
      ? new Promise((resolve) => {
          finish = () => resolve(baseGet(connectionId, target))
        })
      : baseGet(connectionId, target)
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const editor = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" })
  expect(editor().readOnly).toBe(false)

  const type = (text: string) =>
    fireEvent.change(editor(), {
      target: { value: `${manifestText()}${text}\n` },
    })
  type("# before")
  hold = true
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await act(async () => {})
  expect(editor().readOnly).toBe(false)
  type("# while reading")

  await act(async () => finish())
  expect(editor().readOnly).toBe(false)
  expect(manifestText()).toContain("# before\n# while reading\n")
})

it("even if Refresh fails, keeps the connected terminal screen and output and shows the reason", async () => {
  const { api, terminals } = fakeApi()
  const baseGet = api.getResource
  let fail = false
  api.getResource = async (connectionId, target) => {
    if (fail) throw "the server has asked for the client to provide credentials"
    return baseGet(connectionId, target)
  }
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  await act(async () => {})
  const write = (text: string) =>
    act(() =>
      terminals.emit({
        kind: "output",
        data: new TextEncoder().encode(text),
      }),
    )
  write("hello\r\n")

  fail = true
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The server has asked for the client to provide credentials",
  )
  // Output arriving while a re-read is not possible is also written to the terminal screen.
  write("world\r\n")
  expect(screen.getByLabelText("Terminal output").textContent).toBe(
    "hello\r\nworld\r\n",
  )
  expect(screen.getByRole("tab", { name: "Terminal" })).toBeTruthy()
})

it("re-reading with Refresh does not stop following logs of the Pods under it and keeps read lines", async () => {
  const { api, logs, startedLogs, stoppedLogs } = fakeApi()
  const baseList = api.listResources
  // On re-read, the list of Pods under it is kept from arriving.
  let holdPods = false
  api.listResources = (connectionId, kind, fieldSelector, labelSelector) =>
    holdPods && labelSelector
      ? new Promise(() => {})
      : baseList(connectionId, kind, fieldSelector, labelSelector)
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  await waitFor(() => expect(startedLogs).toEqual(["web-1", "web-2"]))
  act(() =>
    logs.byPod.get("web-1")?.({ kind: "lines", lines: logLines("ready") }),
  )
  await nextFrame()

  holdPods = true
  const refresh = screen.getByRole<HTMLButtonElement>("button", {
    name: "Refresh",
  })
  fireEvent.click(refresh)
  await waitFor(() =>
    expect(refresh.getAttribute("aria-disabled")).toBe("true"),
  )
  await waitFor(() =>
    expect(refresh.getAttribute("aria-disabled")).not.toBe("true"),
  )
  expect(stoppedLogs).toEqual([])
  expect(startedLogs).toEqual(["web-1", "web-2"])
  expect(screen.getByRole("log").textContent).toContain("ready")
})

it("deleting a Pod opened from all-kinds search results re-reads them, not the hidden list", async () => {
  const { api, listed } = fakeApi()
  await openCluster(api)
  fireEvent.change(screen.getByRole("combobox", { name: "Search resources" }), {
    target: { value: "pods-1" },
  })
  await screen.findByRole("region", { name: "Search results" })
  fireEvent.click(await screen.findByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  const reads = (plural: string) =>
    listed.filter((entry) => entry === `c1:${plural}`).length
  const deployments = reads("deployments")
  const pods = reads("pods")

  fireEvent.click(screen.getByRole("button", { name: "Delete" }))
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", {
      name: "Delete pod",
    }),
  )
  await waitFor(() => expect(reads("deployments")).toBe(deployments + 1))
  // Only the single read by the search. The hidden Pods list is not read.
  expect(reads("pods")).toBe(pods + 1)
})

it("deleting a Pod opened from the map re-reads the map, not the hidden list", async () => {
  const { api, listed } = fakeApi()
  let mapReads = 0
  api.clusterMap = async () => {
    mapReads += 1
    return MAP
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const shop = await screen.findByRole("group", { name: "Namespace shop" })
  fireEvent.click(within(shop).getByRole("button", { name: /^Pod web-a/ }))
  fireEvent.click(
    within(screen.getByRole("complementary", { name: "Selection" })).getByRole(
      "button",
      { name: "Open details" },
    ),
  )
  await screen.findByRole("dialog")
  await screen.findByText("Running")
  const before = mapReads
  const podReads = listed.filter((entry) => entry === "c1:pods").length

  fireEvent.click(screen.getByRole("button", { name: "Delete" }))
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", {
      name: "Delete pod",
    }),
  )
  await waitFor(() => expect(mapReads).toBe(before + 1))
  expect(listed.filter((entry) => entry === "c1:pods").length).toBe(podReads)
})

it("New for a kind without a fixed template lists required fields from the cluster, not blocking empty ones", async () => {
  const { api, applied } = fakeApi()
  const asked: string[] = []
  api.readSchema = async (_, { group, version, kind }) => {
    asked.push(`${group}/${version}/${kind}`)
    return { kind: "read", readAt: 0, ...WIDGET }
  }
  await openCluster(api)
  // A template with decided contents is not replaced even when the definition arrives.
  fireEvent.click(screen.getByRole("button", { name: "New" }))
  await screen.findByRole("dialog")
  await waitFor(() => expect(asked).toEqual(["/v1/Pod"]))
  expect(manifestText()).toContain("image: nginx:1.27")
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  fireEvent.click(screen.getByRole("button", { name: "Ingresses" }))
  fireEvent.click(await screen.findByRole("button", { name: "New" }))
  await waitFor(() =>
    expect(manifestText()).toContain('mode: "" # string, one of: Fast, Safe'),
  )
  expect(screen.getByRole("list", { name: "Problems" }).textContent).toContain(
    "spec.host is required and is still empty",
  )
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace('name: ""', "name: web") },
  })
  fireEvent.click(screen.getByRole("button", { name: "Create" }))
  await waitFor(() => expect(applied).toHaveLength(1))
})

it("the New template has the context namespace, and removing that line warns it will be created there", async () => {
  const { api } = fakeApi()
  const connect = api.connect
  // The kubeconfig context has a namespace written.
  api.connect = async (...args) => {
    const outcome = await connect(...args)
    return outcome.kind === "connected"
      ? {
          ...outcome,
          connection: { ...outcome.connection, namespace: "team-a" },
        }
      : outcome
  }
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "New" }))
  await screen.findByRole("dialog")
  expect(manifestText()).toContain("namespace: team-a")

  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: {
      value: manifestText()
        .replace('name: ""', "name: web")
        .replace("  namespace: team-a\n", ""),
    },
  })
  expect(screen.getByRole("list", { name: "Problems" }).textContent).toContain(
    'metadata.namespace is not set, so this resource will be created in the "team-a" namespace (the namespace of the kubeconfig context).',
  )
  // Warnings do not stop creation.
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Create" }).disabled,
  ).toBe(false)
})

it("rejected by conflict, lists the other changes, takes chosen ones into edits and saves with the new version", async () => {
  const { api, applied } = fakeApi()
  const getResource = api.getResource
  let changed = false
  // The version after, elsewhere, the image changed and one field was added.
  api.getResource = async (connectionId, target) => {
    const object = (await getResource(connectionId, target)) as {
      metadata: Record<string, unknown>
      spec: { containers: Record<string, unknown>[] }
    }
    if (!changed) return object
    const [container] = object.spec.containers
    return {
      ...object,
      metadata: { ...object.metadata, resourceVersion: "9" },
      spec: {
        ...object.spec,
        priorityClassName: "high",
        containers: [{ ...container, image: "nginx:1.26" }],
      },
    }
  }
  const apply = api.applyManifest
  let refused = false
  // The first check is rejected because it was changed elsewhere.
  api.applyManifest = async (connectionId, manifest, mode, dryRun) => {
    if (refused) return apply(connectionId, manifest, mode, dryRun)
    refused = true
    changed = true
    return {
      kind: "rejected",
      code: 409,
      replaced: false,
      changed: false,
      causes: [],
      error: "the object has been modified",
      conflict: true,
    }
  }
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  // Not shown after a normal open.
  expect(
    screen.queryByRole("button", { name: "Reload and keep my edits" }),
  ).toBeNull()

  const edited = manifestText()
    .replace("nginx:latest", "nginx:1.27")
    .concat("# mine\n")
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: edited },
  })
  fireEvent.click(screen.getByRole("button", { name: "Review and save" }))
  await screen.findByRole("heading", {
    name: "1 conflict, 1 change on the server",
  })
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull()

  // Edits remain after closing, and the same screen can be opened from above the body.
  fireEvent.click(screen.getByRole("button", { name: "Back to editing" }))
  expect(manifestText()).toBe(edited)
  fireEvent.click(
    screen.getByRole("button", { name: "Reload and keep my edits" }),
  )
  fireEvent.click(await screen.findByRole("button", { name: /^Keep mine: / }))
  fireEvent.click(screen.getByRole("button", { name: "Merge into editor" }))
  expect(manifestText()).toContain("nginx:1.27")
  expect(manifestText()).toContain("priorityClassName: high")
  expect(manifestText()).toContain("# mine")
  expect(applied).toEqual([])

  await reviewAndSave()
  await waitFor(() => expect(applied).toHaveLength(1))
  expect(applied[0].manifest).toMatchObject({
    metadata: { resourceVersion: "9" },
    spec: {
      priorityClassName: "high",
      containers: [{ image: "nginx:1.27" }],
    },
  })
})

it("after saving, shows a result row and can put the body restoring the pre-save version into the editor", async () => {
  const { api, applied } = fakeApi()
  const getResource = api.getResource
  const apply = api.applyManifest
  let latest: unknown = null
  api.getResource = async (...args) => latest ?? getResource(...args)
  api.applyManifest = async (connectionId, manifest, mode, dryRun) => {
    const outcome = await apply(connectionId, manifest, mode, dryRun)
    if (!dryRun && outcome.kind === "done") latest = outcome.object
    return outcome
  }
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const original = manifestText()
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: original.replace("nginx:latest", "nginx:1.27") },
  })
  await reviewAndSave()
  expect(await screen.findByText(/^Saved at \d\d:\d\d:\d\d$/)).toBeTruthy()

  const previous = () =>
    screen.getByRole("button", { name: "Edit previous version" })
  // While editing continues, it is disabled so as not to discard those edits.
  const saved = manifestText()
  const type = (value: string) =>
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: { value },
    })
  type(`${saved}# more\n`)
  expect(previous().getAttribute("aria-disabled")).toBe("true")
  type(saved)
  fireEvent.click(previous())
  const diff = await screen.findByRole("region", { name: "Diff" })
  expect(diff.textContent).toContain("image: nginx:latest")
  fireEvent.click(screen.getByRole("button", { name: "Edit this version" }))
  expect(manifestText()).toContain("image: nginx:latest")
  // Sent only when confirmed and saved.
  expect(applied).toHaveLength(1)

  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  expect(screen.queryByText(/^Saved at/)).toBeNull()
})

it("closing before the save answers keeps the restore version on reopening; copy result reported in one place", async () => {
  const { api } = fakeApi()
  const apply = api.applyManifest
  let finish: () => void = () => {}
  api.applyManifest = async (connectionId, manifest, mode, dryRun) => {
    if (!dryRun)
      await new Promise<void>((resolve) => {
        finish = resolve
      })
    return apply(connectionId, manifest, mode, dryRun)
  }
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace("nginx:latest", "nginx:1.27") },
  })
  await reviewAndSave()
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", { name: "Close" }),
  )
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await act(async () => finish())

  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.click(screen.getByRole("button", { name: "More" }))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /^Previous versions/ }),
  )
  await screen.findByRole("heading", { name: "Previous versions" })
  fireEvent.click(screen.getByRole("button", { name: "Copy as diff" }))
  expect(await screen.findAllByText(/the diff/)).toHaveLength(1)
})

it("a Deployment save is watched until rolled out in the result row, linking logs and events if stuck", async () => {
  const { api } = fakeApi()
  const getResource = api.getResource
  let saved: Record<string, unknown> | null = null
  let status: Record<string, unknown> = {}
  api.getResource = async (...args) => {
    const object = (saved ?? (await getResource(...args))) as Record<
      string,
      unknown
    >
    return { ...object, status: saved ? status : object.status }
  }
  api.applyManifest = async (_connectionId, manifest, _mode, dryRun) => {
    const sent = manifest as { metadata: Record<string, unknown> }
    const object = dryRun
      ? sent
      : {
          ...sent,
          metadata: { ...sent.metadata, resourceVersion: "8", generation: 5 },
        }
    if (!dryRun) saved = object
    return { kind: "done", object, warnings: [] }
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  await screen.findByRole("cell", { name: /^web-1/ })
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: {
      value: manifestText().replace("spec:\n", "spec:\n  replicas: 2\n"),
    },
  })
  await reviewAndSave()
  expect(
    await screen.findByText(
      /^Saved at .+\. Waiting for the controller to observe the latest change/,
    ),
  ).toBeTruthy()

  // The controller reported that it cannot proceed.
  status = {
    observedGeneration: 5,
    replicas: 2,
    updatedReplicas: 1,
    availableReplicas: 1,
    conditions: [
      {
        type: "Progressing",
        status: "False",
        reason: "ProgressDeadlineExceeded",
      },
    ],
  }
  const failed = await screen.findByText(
    /^Saved at .+\. 1 of 2 updated/,
    undefined,
    { timeout: 5000 },
  )
  expect(failed.closest('[role="alert"]')).not.toBeNull()
  expect(screen.getByRole("button", { name: "Open logs" })).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Open events" }))
  expect(
    screen.getByRole("tab", { name: "Events" }).getAttribute("aria-selected"),
  ).toBe("true")
  // The previous version can be opened in the YAML tab from another tab too.
  fireEvent.click(screen.getByRole("button", { name: "Edit previous version" }))
  expect(
    await screen.findByRole("heading", { name: "Previous versions" }),
  ).toBeTruthy()
})

describe("confirmation rejected", () => {
  const rejectCheck = async (code: number) => {
    const { api, applied } = fakeApi()
    const apply = api.applyManifest
    api.applyManifest = async (connectionId, manifest, mode, dryRun) =>
      dryRun
        ? {
            kind: "rejected",
            code,
            error: "the server said no",
            conflict: code === 409,
            replaced: false,
            changed: false,
            causes: [],
          }
        : apply(connectionId, manifest, mode, dryRun)
    await openCluster(api)
    await openPod()
    fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: { value: manifestText().replace("nginx:latest", "nginx:1.27") },
    })
    fireEvent.click(screen.getByRole("button", { name: "Review and save" }))
    await screen.findByRole("alert")
    return { api, applied }
  }
  const SKIP = { name: "Review without the check" }
  const SHOW = { name: "Reload and keep my edits" }

  it("if the check ends in 500, shows it was not checked and can save from the confirmation screen", async () => {
    const { applied } = await rejectCheck(500)
    expect(screen.queryByRole("button", SHOW)).toBeNull()
    fireEvent.click(screen.getByRole("button", SKIP))
    expect(
      await screen.findByText(/^Not checked by the API server/),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(applied).toHaveLength(1))
  })

  it.each([403, 422])(
    "with %i, offers no way to proceed unchecked",
    async (code) => {
      await rejectCheck(code)
      expect(screen.queryByRole("button", SKIP)).toBeNull()
      expect(screen.queryByRole("button", SHOW)).toBeNull()
    },
  )
})

describe("API server warnings", () => {
  // Attaches one warning to save and creation.
  const warning = (api: ReturnType<typeof fakeApi>["api"]) => {
    const apply = api.applyManifest
    api.applyManifest = async (...args) => {
      const outcome = await apply(...args)
      return outcome.kind === "done"
        ? { ...outcome, warnings: ["spec.a is deprecated"] }
        : outcome
    }
  }
  const create = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "New" }))
    await screen.findByRole("button", { name: "Create" })
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: { value: manifestText().replace('name: ""', "name: made") },
    })
    fireEvent.click(screen.getByRole("button", { name: "Create" }))
  }

  it("creation warnings show with the created name in the result row of the pane opened instead, and can be closed", async () => {
    const { api } = fakeApi()
    warning(api)
    await openCluster(api)
    await create()

    const note = await screen.findByText(
      /^Created Pod made with 1 warning from the API server/,
    )
    expect(note.textContent).toContain("spec.a is deprecated")
    expect(note.className).not.toContain("text-destructive")
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
    expect(screen.queryByText(/^Created Pod made/)).toBeNull()
  })

  const createKind = async (apiVersion: string, kind: string) => {
    fireEvent.click(await screen.findByRole("button", { name: "New" }))
    await screen.findByRole("button", { name: "Create" })
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: {
        value: `apiVersion: ${apiVersion}\nkind: ${kind}\nmetadata:\n  name: made\n  namespace: default\n`,
      },
    })
    fireEvent.click(screen.getByRole("button", { name: "Create" }))
  }

  it("even before discovery is done, opens the created Argo CD resource in the detail pane with warnings", async () => {
    const { api } = fakeApi()
    warning(api)
    await openCluster(api)
    await createKind("argoproj.io/v1alpha1", "Application")

    await screen.findByText(/^Created Application made with 1 warning/)
    expect(screen.getByRole("dialog").textContent).toContain(
      "Application in default",
    )
  })

  it("warnings for kinds the detail pane cannot open show above the tabs and can be closed", async () => {
    const { api } = fakeApi()
    warning(api)
    await openCluster(api)
    await createKind("example.com/v1", "Widget")

    const note = await screen.findByText(/^Created Widget made with 1 warning/)
    expect(note.textContent).toContain("spec.a is deprecated")
    expect(screen.queryByRole("dialog")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
    expect(screen.queryByText(/^Created Widget made/)).toBeNull()
  })

  it("save warnings appear in the list below the body", async () => {
    const { api } = fakeApi()
    warning(api)
    await openCluster(api)
    await openPod()
    fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: { value: manifestText().replace("nginx:latest", "nginx:1.27") },
    })
    await reviewAndSave()
    expect(
      await screen.findAllByText("Saved with 1 warning from the API server"),
    ).toHaveLength(2)
    expect(
      screen.getByRole("list", { name: "Problems" }).textContent,
    ).toContain("Warning from the server: spec.a is deprecated")
  })
})

describe("Secret values", () => {
  const withSecretData = (api: ReturnType<typeof fakeApi>["api"]) => {
    const getResource = api.getResource
    api.getResource = async (connectionId, target) => {
      const object = (await getResource(connectionId, target)) as Record<
        string,
        unknown
      >
      return {
        ...object,
        data: { password: "c2VjcmV0LXZhbHVl" },
      }
    }
  }

  it("the Secret YAML tab masks values and shows them after Reveal", async () => {
    const { api } = fakeApi()
    withSecretData(api)
    await openCluster(api)
    fireEvent.click(screen.getByRole("button", { name: "Secrets" }))
    fireEvent.click(await screen.findByRole("cell", { name: "secrets-1" }))
    await screen.findByRole("dialog")
    fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
    await waitFor(() => expect(manifestText()).toContain("password: <hidden>"))
    expect(manifestText()).not.toContain("c2VjcmV0LXZhbHVl")
    expect(screen.getByText("Secret values are hidden.")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Reveal" }))
    expect(manifestText()).toContain("password: c2VjcmV0LXZhbHVl")
    expect(screen.queryByText("Secret values are hidden.")).toBeNull()
  })

  it("ConfigMap values are not masked", async () => {
    const { api } = fakeApi()
    withSecretData(api)
    await openCluster(api)
    fireEvent.click(screen.getByRole("button", { name: "ConfigMaps" }))
    fireEvent.click(await screen.findByRole("cell", { name: "configmaps-1" }))
    await screen.findByRole("dialog")
    fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
    await waitFor(() =>
      expect(manifestText()).toContain("password: c2VjcmV0LXZhbHVl"),
    )
    expect(screen.queryByText("Secret values are hidden.")).toBeNull()
  })

  it("the Secret template in the creation pane is not masked", async () => {
    const { api } = fakeApi()
    await openCluster(api)
    fireEvent.click(screen.getByRole("button", { name: "Secrets" }))
    await screen.findByRole("cell", { name: "secrets-1" })
    fireEvent.click(screen.getByRole("button", { name: "New" }))
    await screen.findByRole("dialog")
    expect(manifestText()).toContain("stringData: {}")
    expect(screen.queryByText("Secret values are hidden.")).toBeNull()
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" })
        .readOnly,
    ).toBe(false)
  })
})
