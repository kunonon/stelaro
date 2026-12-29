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
  chooseAction,
  fakeApi,
  manifestText,
  openCluster,
  openPod,
  reviewAndSave,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"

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

it("while read-only, the Files tab cannot upload but can download", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked, revealed } = fakeDesktopApi()
  await openCluster(api, undefined, desktop, { writable: false })
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))

  // Set up the file dialog to return something. If blocking broke and it could be pressed, it would
  // proceed to sending.
  picked.files = ["/Users/me/a.txt"]
  picked.folder = "/Users/me"
  for (const name of ["Choose files…", "Choose folder…"]) {
    const button = screen.getByRole("button", { name })
    expect(button.getAttribute("aria-disabled")).toBe("true")
    fireEvent.click(button)
  }
  await act(async () => {})
  expect(transfers.uploads).toEqual([])

  picked.folder = "/Users/me/Downloads"
  fireEvent.change(
    screen.getByRole("textbox", { name: "Path in the container" }),
    { target: { value: "/var/log/app.log" } },
  )
  fireEvent.click(screen.getByRole("button", { name: "Download…" }))
  await waitFor(() =>
    expect(transfers.downloads).toEqual([
      [
        { namespace: "kube-system", pod: "pods-1", container: "app" },
        "/var/log/app.log",
        "/Users/me/Downloads",
      ],
    ]),
  )
  act(() => transfers.emit({ kind: "progress", bytes: 2048, total: null }))
  expect(screen.getByText("Downloading… 2.0 KiB")).toBeTruthy()
  act(() =>
    transfers.emit({
      kind: "end",
      error: null,
      path: "/Users/me/Downloads/app.log",
      warning: null,
    }),
  )
  expect(screen.getByText("Saved to /Users/me/Downloads/app.log")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Show in folder" }))
  await waitFor(() => expect(revealed).toEqual(["/Users/me/Downloads/app.log"]))
})

it("Browse… in Files starts from mounts, walks folders and puts the chosen path in the field, even read-only", async () => {
  const { api, transfers } = fakeApi()
  const base = api.getResource
  api.getResource = async (id, target) => ({
    ...((await base(id, target)) as object),
    spec: {
      containers: [
        {
          name: "app",
          volumeMounts: [{ name: "data", mountPath: "/data", readOnly: true }],
        },
      ],
      volumes: [{ name: "data", persistentVolumeClaim: { claimName: "web" } }],
    },
  })
  const file = { size: null, modified: null, target: null, exact: true }
  transfers.folder = (path) =>
    path === "/data"
      ? {
          kind: "listed",
          entries: [
            { ...file, name: "a\nb.txt", kind: "file", size: 2048 },
            { ...file, name: "broken", kind: "file", exact: false },
            { ...file, name: "now", kind: "link", target: "logs" },
            { ...file, name: "logs", kind: "folder" },
          ],
          truncated: true,
          namesOnly: false,
          note: null,
        }
      : { kind: "noLs" }
  await openCluster(api, undefined, fakeDesktopApi().desktop, {
    writable: false,
  })
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  const button = (name: string) => screen.getByRole("button", { name })

  fireEvent.click(button("Browse folders for the download source"))
  // The first screen is drawn from the Pod definition alone and runs nothing yet.
  const start = screen.getByRole("list", { name: "Starting folders" })
  expect(start.textContent).toContain("/data")
  expect(start.textContent).toMatch(/web.*read-only/)
  expect(transfers.folders).toEqual([])

  fireEvent.click(button("/data"))
  const items = await screen.findByRole("list", { name: "Items" })
  expect(transfers.folders).toEqual([
    [{ namespace: "kube-system", pod: "pods-1", container: "app" }, "/data"],
  ])
  // Folders are listed first.
  expect(
    within(items)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    expect.stringMatching(/^logsFolder/),
    expect.stringMatching(/^a.*b\.txtFile, 2\.0 KiB/),
    expect.stringMatching(/^brokenFile/),
    expect.stringMatching(/^nowLink, to logs/),
  ])
  expect(screen.getByText(/^Only the first 4 items are listed\./)).toBeTruthy()
  expect(screen.getByText(/^Downloading a link copies/)).toBeTruthy()
  // Items whose original name is unknown cannot be selected.
  expect(screen.queryByRole("button", { name: "Select broken" })).toBeNull()
  fireEvent.click(button("Select now"))
  const source = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Path in the container",
  })
  expect(source.value).toBe("/data/now")
  expect(document.activeElement).toBe(source)
  expect(screen.queryByRole("list", { name: "Items" })).toBeNull()

  // Only folders can be chosen as the destination.
  fireEvent.click(button("Browse folders for the upload destination"))
  fireEvent.click(button("/data"))
  await screen.findByRole("list", { name: "Items" })
  expect(screen.queryByRole("button", { name: /^Select / })).toBeNull()
  fireEvent.click(button("Use this folder"))
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "To folder" }).value,
  ).toBe("/data")

  // If there is no ls, shows the reason and keeps the field for typing by hand.
  fireEvent.click(button("Browse folders for the upload destination"))
  fireEvent.click(button("/"))
  expect(await screen.findByText(/^This container has no ls/)).toBeTruthy()
  expect(screen.getByRole("textbox", { name: "To folder" })).toBeTruthy()
})

it("names chosen with Browse… are sent with surrounding spaces and newlines; editing the field makes it typed", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  picked.folder = "/Users/me"
  picked.files = ["/Users/me/a.txt"]
  const entry = { size: null, modified: null, target: null, exact: true }
  transfers.folder = () => ({
    kind: "listed",
    entries: [
      { ...entry, name: "a ", kind: "file" },
      { ...entry, name: "b\nc ", kind: "folder" },
    ],
    truncated: false,
    namesOnly: false,
    note: null,
  })
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  const button = (name: string) => screen.getByRole("button", { name })
  const field = (name: string) => screen.getByRole("textbox", { name })

  fireEvent.click(button("Browse folders for the download source"))
  fireEvent.click(button("/"))
  await screen.findByRole("list", { name: "Items" })
  fireEvent.click(screen.getAllByRole("button", { name: /^Select a/ })[0])
  const source = field("Path in the container")
  const note = document.getElementById(
    source.getAttribute("aria-describedby") ?? "",
  )
  expect(note?.textContent).toBe('Exact path: "/a "')
  fireEvent.click(button("Download…"))
  await waitFor(() => expect(transfers.downloads).toHaveLength(1))
  expect(transfers.downloads[0][1]).toBe("/a ")
  act(() =>
    transfers.emit({ kind: "end", error: null, path: "/x", warning: null }),
  )

  fireEvent.click(button("Browse folders for the upload destination"))
  fireEvent.click(button("/"))
  const items = await screen.findByRole("list", { name: "Items" })
  fireEvent.click(within(items).getByRole("button", { name: /^b/ }))
  await screen.findByRole("list", { name: "Items" })
  fireEvent.click(button("Use this folder"))
  expect(screen.getByText('"/b\\nc "')).toBeTruthy()
  fireEvent.click(button("Choose files…"))
  await waitFor(() => expect(transfers.uploads).toHaveLength(1))
  expect(transfers.checks[0]).toContain("/b\nc ")
  expect(transfers.uploads[0]).toContain("/b\nc ")

  fireEvent.change(source, { target: { value: " /var/log " } })
  expect(source.getAttribute("aria-describedby")).toBeNull()
})

it("Browse… blocks unreadable places, allows non-folders only for download, and returns to the button on close", async () => {
  const { api, transfers } = fakeApi()
  await openCluster(api, undefined, fakeDesktopApi().desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  const button = (name: string) => screen.getByRole("button", { name })
  const chooser = () =>
    screen.queryByRole("button", { name: /^(Use|Select) this/ })

  transfers.folder = () => {
    throw new Error("ls: /: Permission denied")
  }
  fireEvent.click(button("Browse folders for the download source"))
  fireEvent.click(button("/"))
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Could not list /: ls: /: Permission denied",
  )
  expect(chooser()).toBeNull()

  transfers.folder = () => ({ kind: "notDirectory" })
  fireEvent.click(button("Volumes"))
  fireEvent.click(button("/"))
  await screen.findByText(/^This is not a folder\. If it is a link/)
  expect(chooser()?.textContent).toBe("Select this item")
  fireEvent.click(
    within(screen.getByRole("region", { name: "Folders in app" })).getByRole(
      "button",
      { name: "Close" },
    ),
  )
  expect(document.activeElement).toBe(
    button("Browse folders for the download source"),
  )

  fireEvent.click(button("Browse folders for the upload destination"))
  fireEvent.click(button("/"))
  await screen.findByText(/^This is not a folder, so files cannot/)
  expect(chooser()).toBeNull()

  transfers.folder = () => ({
    kind: "listed",
    entries: [
      {
        name: "logs",
        kind: "folder",
        size: null,
        modified: null,
        target: null,
        exact: true,
      },
    ],
    truncated: false,
    namesOnly: true,
    note: null,
  })
  fireEvent.click(button("Volumes"))
  fireEvent.click(button("/"))
  expect(await screen.findByText(/so only names are listed\.$/)).toBeTruthy()
})

it("cancelling a download shows it was cancelled from the end that arrives", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  // The end is delivered separately after asking to cancel.
  transfers.endOnCancel = false
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))

  picked.folder = "/Users/me/Downloads"
  fireEvent.change(
    screen.getByRole("textbox", { name: "Path in the container" }),
    { target: { value: "/var/log/app.log" } },
  )
  fireEvent.click(screen.getByRole("button", { name: "Download…" }))
  await waitFor(() => expect(transfers.downloads).toHaveLength(1))
  // Proceed until starting finishes.
  await act(async () => {})

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(transfers.cancelled).toBe(1)
  // Until the end arrives, do not decide it was canceled.
  expect(screen.queryByText("Download cancelled")).toBeNull()
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy()

  act(() => transfers.emit({ kind: "cancelled" }))
  expect(screen.getByText("Download cancelled")).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull()
})

it("closing while a file is being sent asks, and closing cancels it", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))

  picked.files = ["/Users/me/a.txt", "/Users/me/b.txt"]
  fireEvent.click(screen.getByRole("button", { name: "Choose files…" }))
  await waitFor(() =>
    expect(transfers.uploads).toEqual([
      [
        { namespace: "kube-system", pod: "pods-1", container: "app" },
        ["/Users/me/a.txt", "/Users/me/b.txt"],
        "/tmp",
        "container",
      ],
    ]),
  )
  act(() => transfers.emit({ kind: "progress", bytes: 512, total: 1024 }))
  expect(screen.getByText("Uploading… 0.5 of 1.0 KiB")).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  const question = screen.getByRole("alert")
  expect(question.textContent).toContain(
    "Close the pane and cancel the file transfer?",
  )
  fireEvent.click(within(question).getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(transfers.cancelled).toBe(1)
})

// Opens a Shell in the Pod's Terminal tab and proceeds until connected.
async function openShell(terminals: ReturnType<typeof fakeApi>["terminals"]) {
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  await act(async () => {})
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "app",
      input: true,
      stdinOnce: false,
    }),
  )
}

it("pressing Show resources with a terminal open and choosing Close closes it and shows namespace resources", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  await openPod()
  await openShell(terminals)

  await chooseAction("Show resources in kube-system")
  const question = screen.getByRole("alert")
  expect(question.textContent).toContain("Close the terminal session?")
  fireEvent.click(within(question).getByRole("button", { name: "Close" }))

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(terminals.closed).toBe(1)
  expect(
    screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search resources",
    }).value,
  ).toBe("namespace=kube-system")
})

it("with both unsaved edits and a terminal, the question before closing lists both", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  await openPod()
  await openShell(terminals)
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: `${manifestText()}# edited\n` },
  })

  fireEvent.click(screen.getByRole("button", { name: "Close" }))

  const question = screen.getByRole("alert")
  expect(question.textContent).toContain(
    "Close the terminal session and discard unsaved changes?",
  )
  expect(
    within(question).getByRole("button", { name: "Keep open" }),
  ).toBeTruthy()
})

it("if the destination has the same name, asks naming it, and Overwrite sends with the chosen owner", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  transfers.check = { checked: true, existing: ["a.txt"] }
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  fireEvent.change(screen.getByRole("combobox", { name: "Owner" }), {
    target: { value: "archive" },
  })

  picked.files = ["/Users/me/a.txt", "/Users/me/b.txt"]
  fireEvent.click(screen.getByRole("button", { name: "Choose files…" }))
  const question = await screen.findByText(
    /^Upload to pod pods-1 in namespace kube-system on dev\? Already in \/tmp: a\.txt\./,
  )
  const target = { namespace: "kube-system", pod: "pods-1", container: "app" }
  expect(transfers.checks).toEqual([
    [target, ["/Users/me/a.txt", "/Users/me/b.txt"], "/tmp"],
  ])
  // Not sent until answered. Nothing has been sent, so it is not counted in the question before
  // closing either.
  expect(transfers.uploads).toEqual([])
  expect(question.closest('[role="alert"]')).not.toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Overwrite" }))
  await waitFor(() =>
    expect(transfers.uploads).toEqual([
      [target, ["/Users/me/a.txt", "/Users/me/b.txt"], "/tmp", "archive"],
    ]),
  )
  expect(screen.queryByRole("button", { name: "Overwrite" })).toBeNull()
})

it("switching to read-only while asking whether to send withdraws the question and sends nothing", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  transfers.check = { checked: true, existing: ["a.txt"] }
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  picked.files = ["/Users/me/a.txt"]
  fireEvent.click(screen.getByRole("button", { name: "Choose files…" }))
  await screen.findByRole("button", { name: "Overwrite" })

  fireEvent.click(screen.getByRole("button", { name: "Writable" }))
  await screen.findByRole("button", { name: "Read-only" })
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Overwrite" })).toBeNull(),
  )
  expect(transfers.uploads).toEqual([])
})

it("pressing Cancel when asked about a same name at the destination sends nothing", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  transfers.check = { checked: true, existing: ["a.txt"] }
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  picked.files = ["/Users/me/a.txt"]
  fireEvent.click(screen.getByRole("button", { name: "Choose files…" }))
  await screen.findByRole("button", { name: "Overwrite" })

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(screen.queryByRole("button", { name: "Overwrite" })).toBeNull()
  expect(transfers.uploads).toEqual([])
  expect(screen.queryByText(/cancelled/)).toBeNull()
})

it("Escape during the Upload question cancels only the question, and pressing again closes the pane", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  transfers.check = { checked: true, existing: ["a.txt"] }
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  picked.files = ["/Users/me/a.txt"]
  fireEvent.click(screen.getByRole("button", { name: "Choose files…" }))
  await screen.findByRole("button", { name: "Overwrite" })
  const pressEscape = () =>
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    })

  // If the heading's question was raised later, cancel that one first.
  fireEvent.click(screen.getByRole("button", { name: "Delete" }))
  expect(screen.getAllByRole("alert")).toHaveLength(2)
  pressEscape()
  expect(screen.getAllByRole("alert")).toEqual([
    screen.getByRole("button", { name: "Overwrite" }).closest("[role=alert]"),
  ])

  pressEscape()
  expect(screen.queryByRole("alert")).toBeNull()
  expect(screen.getByRole("dialog")).toBeTruthy()
  expect(transfers.uploads).toEqual([])

  pressEscape()
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

it("Escape while the Upload question is hidden in another tab closes the pane", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  transfers.check = { checked: true, existing: ["a.txt"] }
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  picked.files = ["/Users/me/a.txt"]
  fireEvent.click(screen.getByRole("button", { name: "Choose files…" }))
  await screen.findByRole("button", { name: "Overwrite" })
  const overview = screen.getByRole("tab", { name: "Overview" })
  fireEvent.click(overview)

  fireEvent.keyDown(overview, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(transfers.uploads).toEqual([])
})

it("if the file finishes sending while asking, withdraws the close question and returns focus to the button", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  picked.files = ["/Users/me/a.txt"]
  fireEvent.click(screen.getByRole("button", { name: "Choose files…" }))
  await waitFor(() => expect(transfers.uploads).toHaveLength(1))

  const close = screen.getByRole("button", { name: "Close" })
  close.focus()
  fireEvent.click(close)
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Keep open" }),
  )

  act(() =>
    transfers.emit({ kind: "end", error: null, path: null, warning: null }),
  )

  expect(screen.queryByRole("button", { name: "Keep open" })).toBeNull()
  expect(screen.queryByRole("dialog")).not.toBeNull()
  expect(document.activeElement).toBe(close)
})

it("with both unsaved edits and a file transfer, the question before closing lists both", async () => {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Files" }))
  picked.files = ["/Users/me/a.txt"]
  fireEvent.click(screen.getByRole("button", { name: "Choose files…" }))
  await waitFor(() => expect(transfers.uploads).toHaveLength(1))
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: `${manifestText()}# edited\n` },
  })

  fireEvent.click(screen.getByRole("button", { name: "Close" }))

  expect(screen.getByRole("alert").textContent).toContain(
    "Close the pane, cancel the file transfer and discard unsaved changes?",
  )
})

it("closing while saving in the detail pane asks, saying that the save will not stop", async () => {
  const { api } = fakeApi()
  // A cluster where the check is fast but the save response is slow.
  const apply = api.applyManifest
  api.applyManifest = (connectionId, manifest, mode, dryRun) =>
    dryRun ? apply(connectionId, manifest, mode, dryRun) : new Promise(() => {})
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace("nginx:latest", "nginx:1.27") },
  })
  await reviewAndSave()
  await screen.findByRole("button", { name: "Saving…" })

  fireEvent.click(screen.getByRole("button", { name: "Close" }))

  const question = screen.getByRole("alert")
  expect(question.textContent).toContain(
    "The save in progress still completes if you close. Close the pane?",
  )
  fireEvent.click(within(question).getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

it("showing a confirmation bar focuses the cancel button, and cancelling returns to the original button", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openPod()

  const deleteButton = screen.getByRole("button", { name: "Delete" })
  deleteButton.focus()
  fireEvent.click(deleteButton)

  const cancel = within(screen.getByRole("alert")).getByRole("button", {
    name: "Cancel",
  })
  expect(document.activeElement).toBe(cancel)
  fireEvent.click(cancel)
  expect(document.activeElement).toBe(deleteButton)
})
