import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import { GONE_REFRESH_MS } from "@/adapter/in/hooks/useResourceDetail"
import {
  fakeApi,
  manifestText,
  openCluster,
  reviewAndSave,
} from "@/adapter/in/tests/fake-cluster-api"
import { RefusedError } from "@/domain/refused"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
vi.mock(
  "@/adapter/in/ui/diff-viewer",
  () => import("@/adapter/in/tests/fake-ui"),
)

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(async () => {
  // Flush the timers left on the fake clock while still fake, then restore.
  cleanup()
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
})

const tick = (ms = AUTO_REFRESH_MS) =>
  act(() => vi.advanceTimersByTimeAsync(ms + 100))
const button = (name: string | RegExp) => screen.getByRole("button", { name })
const tab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }))
const edit = (from: string, to: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace(from, to) },
  })

interface Body {
  apiVersion: string
  kind: string
  metadata: Record<string, unknown>
  data?: Record<string, string>
  status?: unknown
}

// One object on the cluster. Rewriting it changes what the next read returns. null means it is
// gone.
function serve(
  api: ReturnType<typeof fakeApi>["api"],
  kind: string,
  data: Record<string, string>,
) {
  const server = {
    reads: 0,
    body: {
      apiVersion: "v1",
      kind,
      metadata: {
        name: `${kind.toLowerCase()}s-1`,
        namespace: "kube-system",
        uid: "u1",
        resourceVersion: "1",
      },
      data,
    } as Body | null,
    // Changes a field and advances the version.
    change(more: Partial<Body>, writer?: string) {
      const body = server.body as Body
      server.body = {
        ...body,
        ...more,
        metadata: {
          ...body.metadata,
          ...more.metadata,
          resourceVersion: String(Number(body.metadata.resourceVersion) + 1),
          ...(writer
            ? {
                managedFields: [
                  {
                    manager: writer,
                    operation: "Update",
                    apiVersion: "v1",
                    time: "2026-12-23T00:00:01Z",
                  },
                ],
              }
            : {}),
        },
      }
    },
  }
  const base = api.getResource
  api.getResource = async (connectionId, target) => {
    if (target.kind.kind !== kind) return base(connectionId, target)
    server.reads += 1
    if (!server.body) throw new RefusedError(404, `"${target.name}" not found`)
    return structuredClone(server.body)
  }
  return server
}

async function open(
  data: Record<string, string> = { color: "red" },
  plural = "ConfigMaps",
) {
  const fake = fakeApi()
  const server = serve(fake.api, plural.slice(0, -1), data)
  await openCluster(fake.api)
  fireEvent.click(button(plural))
  fireEvent.click(
    await screen.findByRole("cell", { name: `${plural.toLowerCase()}-1` }),
  )
  await screen.findByRole("dialog")
  await screen.findByRole("tab", { name: "YAML" })
  await waitFor(() => expect(server.reads).toBeGreaterThan(0))
  return { ...fake, server }
}

describe("changed elsewhere", () => {
  it("if editing, the body is left alone, and the writer name and a way to re-read keeping edits are shown", async () => {
    const { server } = await open()
    tab("YAML")
    edit("red", "blue")
    server.change({ data: { color: "red", size: "9" } }, "kubectl-edit")
    await tick()
    expect(manifestText()).toContain("color: blue")
    expect(manifestText()).not.toContain("size")
    expect(screen.getByText(/^Changed on the cluster/)).toBeTruthy()
    expect(screen.getByText(/Last writers: kubectl-edit/)).toBeTruthy()

    // From other tabs too, you can move to the YAML merge screen.
    tab("Overview")
    fireEvent.click(button("Reload and keep my edits"))
    await screen.findByRole("heading", {
      name: "No conflicts, 1 change on the server",
    })
    // While it is open, the same thing is not shown again.
    expect(screen.queryByText(/^Changed on the cluster/)).toBeNull()
    fireEvent.click(button("Merge into editor"))
    expect(manifestText()).toContain("color: blue")
    expect(manifestText()).toContain('size: "9"')
    await tick()
    expect(screen.queryByText(/on the cluster/)).toBeNull()
  })

  it("a change while the confirmation screen is shown can still switch to the merge screen", async () => {
    const { server } = await open()
    tab("YAML")
    edit("red", "blue")
    fireEvent.click(button("Review and save"))
    await screen.findByRole("heading", { name: "1 field changed" })
    server.change({ data: { color: "green" } })
    await tick()
    fireEvent.click(button("Reload and keep my edits"))
    expect(
      await screen.findByRole("heading", { name: /^1 conflict/ }),
    ).toBeTruthy()
  })

  it("a status-only change says the save may still be rejected, without urging a re-read", async () => {
    const { server } = await open()
    tab("YAML")
    edit("red", "blue")
    server.change({ status: { ready: true } })
    await tick()
    expect(
      screen.getByText(/^Only the status changed on the cluster/),
    ).toBeTruthy()
    expect(screen.getByText(/Saving may still be refused/)).toBeTruthy()
    expect(
      screen.queryByRole("button", { name: "Reload and keep my edits" }),
    ).toBeNull()
  })

  it("a Secret is not re-read in the background even with YAML shown", async () => {
    const { server } = await open({ password: "b2xk" }, "Secrets")
    tab("YAML")
    const { reads } = server
    await tick(AUTO_REFRESH_MS * 3)
    expect(server.reads).toBe(reads)
  })
})

describe("disappeared", () => {
  it("shows the last read time and removed fields, lets you recreate, and shows the new one in the detail below", async () => {
    const { server, applied } = await open()
    server.change({
      metadata: { ownerReferences: [{ kind: "App", name: "x", uid: "o" }] },
    })
    await tick()
    const last = server.body as Body
    server.body = null
    await tick()
    expect(screen.getByText(/^This resource no longer exists/)).toBeTruthy()
    expect(screen.getByText(/Last read at .+, not found at /)).toBeTruthy()
    // The previous contents are kept and it is not shown as a failure.
    expect(screen.queryByText(/Could not refresh/)).toBeNull()

    fireEvent.click(button("Recreate…"))
    const notes = await screen.findByRole("region", {
      name: "About this manifest",
    })
    expect(notes.textContent).toContain(
      "Create adds ConfigMap/configmaps-1 in kube-system to ",
    )
    expect(notes.textContent).toContain("metadata.ownerReferences")
    const pane = screen
      .getAllByRole("dialog")
      .find((dialog) => dialog.contains(notes)) as HTMLElement
    const text = within(pane).getByRole<HTMLTextAreaElement>("textbox", {
      name: "Manifest",
    }).value
    expect(text).toContain("color: red")
    expect(text).not.toMatch(/uid|resourceVersion|ownerReferences/)

    server.body = { ...last, metadata: { ...last.metadata, uid: "u2" } }
    fireEvent.click(within(pane).getByRole("button", { name: "Create" }))
    await waitFor(() => expect(applied).toHaveLength(1))
    await waitFor(() =>
      expect(screen.queryByText(/^This resource no longer/)).toBeNull(),
    )
    expect(screen.queryByText(/^This is a new resource/)).toBeNull()
  })

  it("after disappearing, keeps reading at intervals, and shows the new one when pressed once it is recreated", async () => {
    const { server } = await open()
    const old = server.body as Body
    server.body = null
    await tick()
    const { reads } = server
    await tick(AUTO_REFRESH_MS * 2)
    expect(server.reads).toBe(reads)
    server.body = {
      ...old,
      metadata: { ...old.metadata, uid: "u2" },
      data: { color: "green" },
    }
    await tick(GONE_REFRESH_MS)
    expect(
      screen.getByText(/^This is a new resource with the same name/),
    ).toBeTruthy()
    tab("YAML")
    expect(manifestText()).toContain("color: red")
    fireEvent.click(button("Show the new one"))
    await waitFor(() => expect(manifestText()).toContain("color: green"))
    expect(screen.queryByText(/^This is a new resource/)).toBeNull()
  })

  it("after showing the new one, results of saves to the previous one are not shown", async () => {
    const { api, server } = await open()
    const apply = api.applyManifest
    api.applyManifest = async (...args) => {
      if (args[3]) return apply(...args)
      server.change({ data: { color: "blue" } })
      return { kind: "done", warnings: [], object: server.body }
    }
    tab("YAML")
    edit("red", "blue")
    await reviewAndSave()
    await screen.findByText(/^Saved at /)
    server.change({ metadata: { uid: "u2" } })
    await tick()
    fireEvent.click(button("Show the new one"))
    await waitFor(() => expect(manifestText()).toContain("uid: u2"))
    expect(screen.queryByText(/^Saved at /)).toBeNull()
  })

  it.each([
    ["Secrets", "Overview"],
    ["ConfigMaps", "Events"],
  ])(
    "pressing Refresh in %s %s does not swap silently, and pressing again shows the new one",
    async (plural, at) => {
      const { server } = await open({ color: "red" }, plural)
      tab(at)
      server.change({ metadata: { uid: "u2" }, data: { color: "green" } })
      fireEvent.click(button("Refresh"))
      const notice = await screen.findByText(/^This is a new resource with the/)
      expect(notice.textContent).toMatch(/Last read at /)
      fireEvent.click(button("Refresh"))
      await waitFor(() =>
        expect(screen.queryByText(/^This is a new resource/)).toBeNull(),
      )
      tab("YAML")
      await waitFor(() => expect(manifestText()).toContain("uid: u2"))
    },
  )

  it("a Secret can be recreated only after its values were revealed", async () => {
    const { server } = await open({ password: "b2xk" }, "Secrets")
    server.body = null
    fireEvent.click(button("Refresh"))
    await screen.findByText(/^This resource no longer exists/)
    expect(button("Recreate…").getAttribute("aria-disabled")).toBe("true")
    tab("YAML")
    fireEvent.click(button("Reveal"))
    expect(button("Recreate…").getAttribute("aria-disabled")).not.toBe("true")
  })
})

it("when a Pod disappears, keeps the last read usage and does not go back to loading", async () => {
  const { server } = await open({}, "Pods")
  await screen.findAllByText("250m")
  server.body = null
  fireEvent.click(button("Refresh"))
  await screen.findByText(/^This resource no longer exists/)
  expect(screen.getAllByText("250m")).not.toHaveLength(0)
  expect(screen.queryByText(/^Reading requests, limits/)).toBeNull()
})

describe("change records", () => {
  it("once gone, does not say it is still reading", async () => {
    const { server } = await open()
    tab("Events")
    fireEvent.click(button("Record changes"))
    expect(screen.getByText(/^Reads every 10 seconds/)).toBeTruthy()
    server.body = null
    await tick()
    expect(screen.queryByText(/^Reads every/)).toBeNull()
    expect(screen.getByText(/no more changes are recorded/)).toBeTruthy()
  })

  it("starting with Events lists writer and before/after on each change, survives reopening until dismissed", async () => {
    const { server } = await open()
    tab("Events")
    const { reads } = server
    await tick()
    // Until started, nothing is read even with Events shown.
    expect(server.reads).toBe(reads)
    fireEvent.click(button("Record changes"))
    expect(document.activeElement).toBe(button("Stop and clear"))
    expect(screen.getByText("No changes yet")).toBeTruthy()
    server.change({ status: { ready: true } })
    await tick()
    expect(screen.getByText("No changes yet")).toBeTruthy()
    server.change({ data: { color: "blue" } }, "helm")
    await tick()
    const list = () => screen.getByRole("region", { name: "Recorded changes" })
    expect(list().textContent).toContain("Last writers: helm")
    expect(list().textContent).toContain("data.color: changed from red to blue")

    fireEvent.click(button("Close"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    server.change({ data: { color: "blue", size: "1" } })
    fireEvent.click(screen.getByRole("cell", { name: "configmaps-1" }))
    fireEvent.click(await screen.findByRole("tab", { name: "Events" }))
    await waitFor(() =>
      expect(within(list()).getAllByText(/previous read/)).toHaveLength(2),
    )
    expect(list().textContent).toContain("data.size: added (1)")

    fireEvent.click(button("Stop and clear"))
    expect(document.activeElement).toBe(button("Record changes"))
  })

  it("no entry is shown for Secrets", async () => {
    await open({ password: "b2xk" }, "Secrets")
    tab("Events")
    await screen.findByText(/Started container/)
    expect(screen.queryByRole("button", { name: "Record changes" })).toBeNull()
  })
})

describe("save with no response", () => {
  const lose = (api: ReturnType<typeof fakeApi>["api"], then: () => void) => {
    const apply = api.applyManifest
    api.applyManifest = async (...args) => {
      if (args[3]) return apply(...args)
      then()
      return { kind: "unanswered", error: "timed out" }
    }
  }

  it("if it was applied, updates the body and adds the evidence", async () => {
    const { api, server } = await open()
    lose(api, () => server.change({ data: { color: "blue" } }, "stelaro"))
    tab("YAML")
    edit("red", "blue")
    await reviewAndSave()
    expect(
      await screen.findByText(/^Could not confirm the result of the save/),
    ).toBeTruthy()
    expect(screen.getByText("Timed out")).toBeTruthy()
    button("Check result").focus()
    fireEvent.click(button("Check result"))
    expect(await screen.findByText(/^Your change was applied/)).toBeTruthy()
    // The pressed button is removed, so move focus to the title.
    expect(document.activeElement?.textContent).toBe("configmaps-1")
    expect(screen.getByText(/newer write by stelaro/)).toBeTruthy()
    expect(manifestText()).toContain('resourceVersion: "2"')
    // A save that was confirmed also goes into the saved versions.
    fireEvent.click(button("More"))
    expect(
      (
        await screen.findByRole("menuitem", { name: /^Previous versions…/ })
      ).getAttribute("aria-disabled"),
    ).not.toBe("true")
    expect(button("Review and save").hasAttribute("disabled")).toBe(true)
  })

  it("if not applied, keeps the edits, and if undecidable, can re-read keeping the edits", async () => {
    const { api, server } = await open()
    lose(api, () => {})
    tab("YAML")
    edit("red", "blue")
    await reviewAndSave()
    fireEvent.click(await screen.findByRole("button", { name: "Check result" }))
    expect(await screen.findByText(/^Not applied as of /)).toBeTruthy()
    expect(manifestText()).toContain("color: blue")

    server.change({ data: { color: "green" } }, "stelaro")
    fireEvent.click(button("Check result"))
    expect(
      await screen.findByText(/^Cannot tell whether your change was applied/),
    ).toBeTruthy()
    fireEvent.click(button("Reload and keep my edits"))
    expect(
      await screen.findByRole("heading", { name: /^1 conflict/ }),
    ).toBeTruthy()
  })

  it("if the re-read fails, gives the reason it could not be checked and can be pressed again", async () => {
    const { api } = await open()
    lose(api, () => {})
    tab("YAML")
    edit("red", "blue")
    await reviewAndSave()
    await screen.findByText(/^Could not confirm the result of the save/)
    api.getResource = async () => {
      throw new Error("connection refused")
    }
    fireEvent.click(button("Check result"))
    const row = await screen.findByText(/^Could not check the result/)
    expect(row.textContent).toMatch(/connection refused/i)
    expect(row.textContent).not.toMatch(/timed out/i)
    expect(button("Check result")).toBeTruthy()
  })

  it("even a recreation without body changes asks before closing while the result is unknown", async () => {
    const { api, server } = await open()
    server.body = null
    await tick()
    lose(api, () => {})
    fireEvent.click(button("Recreate…"))
    const notes = await screen.findByRole("region", {
      name: "About this manifest",
    })
    const pane = within(notes.closest("[role=dialog]") as HTMLElement)
    fireEvent.click(pane.getByRole("button", { name: "Create" }))
    await pane.findByText(/^Could not confirm the result of the creation/)
    const close = () =>
      fireEvent.click(
        pane
          .getAllByRole("button", { name: "Close" })
          .find((found) => found.hasAttribute("data-sheet-close")) as Element,
      )
    close()
    expect(
      pane.getByText(
        "The result of the creation is not confirmed. Close the pane?",
      ),
    ).toBeTruthy()
    fireEvent.click(pane.getByRole("button", { name: "Keep open" }))
    // The tab close question does not say there are edits to discard either.
    fireEvent.click(
      screen.getByRole("button", { name: "Close dev", hidden: true }),
    )
    expect(
      screen.getByText(
        'Close the tab "dev"? The result of a save or creation is not confirmed.',
      ),
    ).toBeTruthy()
    fireEvent.click(
      screen.getByRole("button", { name: "Keep open", hidden: true }),
    )
    // After closing the result row, there is nothing to lose.
    fireEvent.click(pane.getByRole("button", { name: "Dismiss" }))
    close()
    await waitFor(() => expect(notes.isConnected).toBe(false))
  })

  it("if the created kind is not in the list, answers that it cannot decide without reading", async () => {
    const { api, server } = await open()
    fireEvent.click(button("Close"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    lose(api, () => {})
    fireEvent.click(button("New"))
    await screen.findByRole("dialog")
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: {
        value: "apiVersion: x.example/v1\nkind: Foo\nmetadata:\n  name: a\n",
      },
    })
    fireEvent.click(button("Create"))
    const { reads } = server
    fireEvent.click(await screen.findByRole("button", { name: "Check result" }))
    expect(await screen.findByText(/^Cannot tell whether/)).toBeTruthy()
    expect(server.reads).toBe(reads)
  })

  it("creation can also be checked, and if done, the created object can be opened", async () => {
    const { api, server } = await open()
    fireEvent.click(button("Close"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    const now = new Date().toISOString()
    server.body = null
    lose(api, () => {
      server.body = {
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: {
          name: "made",
          namespace: "default",
          uid: "u9",
          resourceVersion: "9",
          creationTimestamp: now,
          managedFields: [
            {
              manager: "stelaro",
              operation: "Update",
              apiVersion: "v1",
              time: now,
            },
          ],
        },
      }
    })
    fireEvent.click(button("New"))
    await screen.findByRole("dialog")
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: {
        // If no namespace is written, look in the namespace where it will be created.
        value: "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: made\n",
      },
    })
    fireEvent.click(button("Create"))
    fireEvent.click(await screen.findByRole("button", { name: "Check result" }))
    expect(await screen.findByText(/^Your change was applied/)).toBeTruthy()
    fireEvent.click(button("Open the resource"))
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toContain(
        "ConfigMap in default",
      ),
    )
  })
})

describe("creating a copy", () => {
  const openCopy = async () => {
    tab("YAML")
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "More" }),
    )
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /^Create a copy…/ }),
    )
    await screen.findByRole("heading", { name: "Create a copy" })
  }
  // The add pane stacked on top.
  const createPane = async () => {
    const notes = await screen.findByRole("region", {
      name: "About this manifest",
    })
    return within(notes.closest("[role=dialog]") as HTMLElement)
  }

  it("in the same place renames; choosing a namespace opens it and sends nothing until Create is pressed", async () => {
    const { applied } = await open()
    await openCopy()
    expect(
      screen.getByText(/ConfigMap\/configmaps-1-copy in kube-system on /),
    ).toBeTruthy()
    const namespace = screen.getByRole("textbox", { name: "Namespace" })
    fireEvent.change(namespace, { target: { value: " " } })
    expect(button("Open the manifest").getAttribute("aria-disabled")).toBe(
      "true",
    )
    fireEvent.change(namespace, { target: { value: "stage" } })
    expect(
      screen.getByText(/ConfigMap\/configmaps-1 in stage on /),
    ).toBeTruthy()
    fireEvent.click(button("Open the manifest"))
    const pane = await createPane()
    expect(applied).toEqual([])
    fireEvent.click(pane.getByRole("button", { name: "Create" }))
    await waitFor(() => expect(applied).toHaveLength(1))
    expect(applied[0]).toEqual({
      mode: "create",
      manifest: {
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: "configmaps-1", namespace: "stage" },
        data: { color: "red" },
      },
    })
    // Returning to the original detail, so report that it was created and let it be opened from
    // there.
    expect(
      await screen.findByText("Created ConfigMap configmaps-1 in stage"),
    ).toBeTruthy()
    fireEvent.click(button("Open the resource"))
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toContain(
        "ConfigMap in stage",
      ),
    )
    expect(screen.queryByText(/^Created ConfigMap/)).toBeNull()
  })

  it("choosing outside the writable scope shows why it cannot be created as is", async () => {
    const { api } = await open()
    await act(() =>
      api.setWriteAccess(
        "c1",
        {
          kind: "writable",
          scope: { kind: "namespace", name: "kube-system" },
          until: null,
        },
        { kind: "writable", scope: { kind: "all" }, until: null },
      ),
    )
    await openCopy()
    expect(screen.queryByText(/Writable only in/)).toBeNull()
    fireEvent.change(screen.getByRole("textbox", { name: "Namespace" }), {
      target: { value: "stage" },
    })
    expect(
      screen.getByText(
        /Writable only in kube-system\. This resource is in stage\./,
      ),
    ).toBeTruthy()
  })

  it("choosing another tab opens in that tab's add pane, and cannot create if read-only", async () => {
    await open()
    // The second tab. New tabs start read-only.
    fireEvent.click(button("New Tab"))
    await screen.findByDisplayValue("dev")
    fireEvent.click(button("Connect"))
    await waitFor(() =>
      expect(screen.getAllByRole("tab", { name: /dev/ })).toHaveLength(2),
    )
    const [first, second] = screen.getAllByRole("tab", { name: /dev/ })
    fireEvent.click(first)
    await openCopy()
    const select = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Cluster tab",
    })
    const other = [...select.options].find((option) =>
      option.text.includes("Read-only"),
    ) as HTMLOptionElement
    fireEvent.change(select, { target: { value: other.value } })
    expect(screen.getByText(/^That tab is read-only/)).toBeTruthy()
    fireEvent.click(button("Open the manifest"))
    const pane = await createPane()
    expect(second.getAttribute("aria-selected")).toBe("true")
    expect(
      pane
        .getByRole("button", { name: "Create" })
        .getAttribute("aria-disabled"),
    ).toBe("true")
  })

  it("a Secret cannot be chosen until its values are revealed", async () => {
    await open({ password: "b2xk" }, "Secrets")
    tab("YAML")
    fireEvent.click(button("More"))
    const item = await screen.findByRole("menuitem", {
      name: /^Create a copy…/,
    })
    expect(item.getAttribute("aria-disabled")).toBe("true")
    expect(item.textContent).toContain("Reveal the values in YAML first")
  })
})
