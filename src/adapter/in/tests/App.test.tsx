import {
  act,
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
  CONTEXTS,
  fakeApi,
  fakeSettings,
  last,
  manifestText,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { pickCluster } from "@/adapter/in/tests/pick-cluster"
import type { ClusterConnection, KubeconfigSource } from "@/domain/cluster"
import type { ConnectOutcome } from "@/port/cluster-api"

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

// Rewrites the values of the connection connect made (to create the case where the re-read
// kubeconfig values differ).
async function withConnection(
  outcome: Promise<ConnectOutcome>,
  change: Partial<ClusterConnection>,
): Promise<ConnectOutcome> {
  const result = await outcome
  return result.kind === "connected"
    ? { ...result, connection: { ...result.connection, ...change } }
    : result
}

it("opening a cluster shows left and right panes, and choosing a kind changes the list", async () => {
  const { api, listed } = fakeApi()
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={fakeSettings().store}
    />,
  )

  // A new tab shows the cluster picker with candidates from the default path.
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))

  // The tab name becomes the target and the Pods list shows first.
  await screen.findByRole("cell", { name: "pods-1" })
  expect(screen.getByRole("tab", { name: "dev" })).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: "Services" }))
  await screen.findByRole("cell", { name: "services-1" })
  expect(listed).toEqual(["c1:pods", "c1:services"])
})

it("choosing a cluster that runs a command on connect shows the command", async () => {
  const { api } = fakeApi()
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={fakeSettings().store}
    />,
  )
  await screen.findByDisplayValue("dev")

  expect(screen.queryByText("cloud-auth get-token")).toBeNull()
  await pickCluster("prod")

  expect(screen.getByText("cloud-auth get-token")).toBeTruthy()
})

it("rewriting the paste field after Load hides previous candidates and blocks connecting until Load again", async () => {
  const { api } = fakeApi()
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={fakeSettings().store}
    />,
  )
  await screen.findByDisplayValue("dev")
  const connect = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "Connect" })
  const contents = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Kubeconfig contents",
    })

  // While nothing has been read yet, do not say not found but show what to do next.
  fireEvent.click(screen.getByRole("button", { name: "File" }))
  expect(screen.getByPlaceholderText("Choose a file first")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Pasted text" }))
  expect(
    screen.getByPlaceholderText("Paste a kubeconfig and press Load"),
  ).toBeTruthy()

  fireEvent.change(contents(), { target: { value: "apiVersion: v1" } })
  fireEvent.click(screen.getByRole("button", { name: "Load" }))
  await screen.findByDisplayValue("dev")
  expect(connect().disabled).toBe(false)

  // The rewritten body was not Loaded, so do not allow connecting with candidates from the
  // previously Loaded body.
  fireEvent.change(contents(), { target: { value: "apiVersion: v2" } })
  expect(screen.queryByDisplayValue("dev")).toBeNull()
  expect(connect().disabled).toBe(true)

  // Switching modes and back also empties the paste field.
  fireEvent.click(screen.getByRole("button", { name: "File" }))
  fireEvent.click(screen.getByRole("button", { name: "Pasted text" }))
  expect(contents().value).toBe("")
})

it("while connecting, the source and Cluster cannot be changed", async () => {
  const { api } = fakeApi()
  let finish = () => {}
  api.connect = (_source, context) =>
    new Promise((resolve) => {
      finish = () =>
        resolve({
          kind: "connected",
          connection: { id: "c1", context, server: "https://dev.example.com" },
        })
    })
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={fakeSettings().store}
    />,
  )
  await screen.findByDisplayValue("dev")

  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await screen.findByText("Connecting…")

  for (const name of ["Default path", "File", "Pasted text"]) {
    expect(screen.getByRole("button", { name }).matches(":disabled")).toBe(true)
  }
  expect(
    screen.getByRole("combobox", { name: "Cluster" }).matches(":disabled"),
  ).toBe(true)
  await act(async () => finish())
  await screen.findByRole("cell", { name: "pods-1" })
})

it("when the default-path kubeconfig has no context, suggests another source", async () => {
  const { api } = fakeApi()
  api.listContexts = async () => ({ contexts: [], missing: null, skipped: [] })
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={fakeSettings().store}
    />,
  )

  expect(await screen.findByText(/The kubeconfig has no contexts/)).toBeTruthy()
  expect(screen.getByPlaceholderText("No clusters found")).toBeTruthy()
})

it("when there is no kubeconfig at the default path, shows where it looked and suggests another source", async () => {
  const { api } = fakeApi()
  api.listContexts = async () => ({
    contexts: [],
    missing: "/home/me/.kube/config",
    skipped: [],
  })
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={fakeSettings().store}
    />,
  )

  expect(
    await screen.findByText(
      "No kubeconfig was found at /home/me/.kube/config. Choose a kubeconfig with File or Pasted text.",
    ),
  ).toBeTruthy()
})

it("a kubeconfig in Pasted text shows no candidates until Load, and targets are read from the Loaded body", async () => {
  const { api } = fakeApi()
  const sources: KubeconfigSource[] = []
  api.listContexts = async (source) => {
    sources.push(source)
    return { contexts: CONTEXTS, missing: null, skipped: [] }
  }
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={fakeSettings().store}
    />,
  )
  await screen.findByDisplayValue("dev")

  fireEvent.click(screen.getByRole("button", { name: "Pasted text" }))
  expect(
    screen.getByPlaceholderText("Paste a kubeconfig and press Load"),
  ).toBeTruthy()
  const load = screen.getByRole<HTMLButtonElement>("button", { name: "Load" })
  expect(load.disabled).toBe(true)

  const box = screen.getByRole("textbox", { name: "Kubeconfig contents" })
  fireEvent.change(box, { target: { value: "apiVersion: v1\n" } })
  expect(load.disabled).toBe(false)
  // Until Load, do not allow connecting with candidates of the previous kubeconfig.
  expect(screen.queryByDisplayValue("dev")).toBeNull()
  fireEvent.click(load)
  await screen.findByDisplayValue("dev")
  expect(last(sources)).toEqual({ kind: "text", text: "apiVersion: v1\n" })

  // After rewriting the body, withdraw candidates until Load is done again.
  fireEvent.change(box, { target: { value: "apiVersion: v1\nkind: Config\n" } })
  expect(screen.queryByDisplayValue("dev")).toBeNull()
  expect(
    screen
      .getByRole<HTMLButtonElement>("button", { name: "Connect" })
      .matches(":disabled"),
  ).toBe(true)
})

it("shows the path of a kubeconfig chosen with File and reads targets from that file", async () => {
  const { api } = fakeApi()
  const sources: KubeconfigSource[] = []
  api.listContexts = async (source) => {
    sources.push(source)
    return { contexts: CONTEXTS, missing: null, skipped: [] }
  }
  const { desktop } = fakeDesktopApi()
  desktop.pickKubeconfigFile = async () => "/home/me/kubeconfig"
  render(
    <App api={api} desktop={desktop} settingsStore={fakeSettings().store} />,
  )
  await screen.findByDisplayValue("dev")

  fireEvent.click(screen.getByRole("button", { name: "File" }))
  fireEvent.click(await screen.findByRole("button", { name: "Choose file…" }))

  expect(await screen.findByText("/home/me/kubeconfig")).toBeTruthy()
  await waitFor(() =>
    expect(last(sources)).toEqual({
      kind: "file",
      path: "/home/me/kubeconfig",
    }),
  )
  await screen.findByDisplayValue("dev")
})

it("the list is kept when moving to another tab and back, and is re-read in the background on return", async () => {
  const { api, listed } = fakeApi()
  await openCluster(api)

  // Opening a new tab switches to the cluster picker and hides the previous tab's list.
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByRole("heading", { name: "Select a cluster" })
  expect(screen.queryByRole("cell", { name: "pods-1" })).toBeNull()

  // Does not read while hidden.
  expect(listed).toEqual(["c1:pods"])

  fireEvent.click(screen.getByRole("tab", { name: "dev" }))
  // The list stays shown while re-reading.
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()
  await waitFor(() => expect(listed).toEqual(["c1:pods", "c1:pods"]))
})

it("moving tabs with the pane open: the hidden pane ignores Escape and does not hide the foreground tab", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByRole("dialog")

  // The pane covers only the tab contents. The tab bar stays visible to assistive technology while
  // the pane is shown.
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  const box = await screen.findByRole("combobox", { name: "Search resources" })
  // A hidden pane does not hide the foreground tab bar from assistive technology (two tabs share a
  // context, so headings are marked).
  expect(screen.getAllByRole("tab", { name: /^dev/ })).toHaveLength(2)
  // Escape for closing candidates reaches document.
  fireEvent.keyDown(box, { key: "Escape" })

  // On return, the pane is still open and again hides the contents of the tab behind from assistive
  // technology, not the tab bar.
  fireEvent.click(screen.getAllByRole("tab", { name: /^dev/ })[0])
  expect(screen.getByRole("dialog")).toBeTruthy()
  expect(screen.getAllByRole("tab", { name: /^dev/ })).toHaveLength(2)
  await waitFor(() =>
    expect(screen.queryByRole("cell", { name: "pods-1" })).toBeNull(),
  )
})

it("moving tabs while editing YAML hides the pane; returning shows the selected tab and edited body as before", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace("nginx:latest", "nginx:1.27") },
  })
  const edited = manifestText()
  expect(edited).toContain("nginx:1.27")

  // While on another tab, do not show the pane.
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByDisplayValue("dev")
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(screen.queryByRole("textbox", { name: "Manifest" })).toBeNull()

  // On return, the selected tab and the body being edited are unchanged.
  fireEvent.click(screen.getByRole("tab", { name: "dev" }))
  expect(screen.getByRole("dialog")).toBeTruthy()
  expect(
    screen.getByRole("tab", { name: "YAML" }).getAttribute("aria-selected"),
  ).toBe("true")
  expect(manifestText()).toBe(edited)
})

it("Pod rows are colored by Status, in all-kinds search results too", async () => {
  const { api } = fakeApi()
  const base = api.listResources
  // fields are passed per kind, so look only at the first three: the two selectors (field and
  // label) and the namespace.
  api.listResources = async (connectionId, kind, ...selectors) =>
    kind.plural === "pods" &&
    selectors.slice(0, 3).every((selector) => !selector)
      ? {
          columns: ["Namespace", "Name", "Status"],
          rows: [
            ["pods-1", "Running"],
            ["done", "Completed"],
            ["crash", "CrashLoopBackOff"],
          ].map(([name, status]) => ({
            key: name,
            name,
            namespace: "kube-system",
            cells: ["kube-system", name, status],
          })),
          truncated: false,
        }
      : base(connectionId, kind, ...selectors)
  await openCluster(api)
  const tones = () =>
    ["pods-1", "done", "crash"].map(
      (name) =>
        screen.getByRole("cell", { name }).closest("tr")?.dataset.tone ?? null,
    )

  expect(tones()).toEqual([null, "muted", "danger"])

  fireEvent.change(screen.getByRole("combobox", { name: "Search resources" }), {
    target: { value: "kube-system" },
  })
  await screen.findByRole("region", { name: "Search results" })
  await screen.findByRole("cell", { name: "crash" })
  expect(tones()).toEqual([null, "muted", "danger"])
})

it("changing row height changes the table row height", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  // The list table has the grid role so that rows can be moved with arrow keys.
  const rowHeight = () =>
    screen.getByRole("grid").style.getPropertyValue("--table-row-height")

  expect(rowHeight()).toBe("32px")
  // Row height is chosen from the same Display as column selection.
  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  const select = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "Row height",
  })
  expect(select.selectedOptions[0].textContent).toBe("Standard")
  expect(screen.getByRole("checkbox", { name: "Name" })).toBeTruthy()
  fireEvent.change(select, { target: { value: "compact" } })

  expect(rowHeight()).toBe("22px")
})

it("closing a connected tab disconnects, and opens a new tab if it was the last", async () => {
  const { api, disconnected } = fakeApi()
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "Close dev" }))

  await waitFor(() => expect(disconnected).toEqual(["c1"]))
  await screen.findByRole("heading", { name: "Select a cluster" })
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "New Tab",
  ])
})

it("the tab bar tablist holds only tabs; close buttons are outside and Tab does not stop on them", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByRole("heading", { name: "Select a cluster" })

  // Querying by role excludes aria-hidden elements, so look at DOM children directly.
  const tablist = screen.getByRole("tablist")
  // The tabs are laid out in the outer flex with close buttons inserted beside them, so the tablist
  // itself creates no box.
  expect(tablist.classList.contains("contents")).toBe(true)
  expect(tablist.classList.contains("inline-flex")).toBe(false)
  const children = Array.from(tablist.children)
  expect(children.map((child) => child.getAttribute("role"))).toEqual([
    "tab",
    "tab",
  ])
  expect(tablist.querySelector('button:not([role="tab"])')).toBeNull()
  expect(tablist.querySelector('[role="switch"]')).toBeNull()

  // There is a close button per tab, pressable from assistive technology. Tab does not stop on it
  // (one tab is one stop),
  // and by keyboard you close with Delete on the focused tab.
  for (const name of ["Close dev", "Close New Tab"]) {
    const close = screen.getByRole("button", { name })
    expect(tablist.contains(close)).toBe(false)
    expect(close.tabIndex).toBe(-1)
    expect(close.getAttribute("aria-hidden")).toBeNull()
  }
  fireEvent.keyDown(screen.getByRole("tab", { name: "New Tab" }), {
    key: "Delete",
  })
  await waitFor(() =>
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "dev",
    ]),
  )
  expect(screen.getByRole("button", { name: "Global Settings" })).toBeTruthy()

  // Headings are truncated, so make the full text readable on mouse hover.
  expect(screen.getByRole("tab", { name: "dev" }).getAttribute("title")).toBe(
    "dev",
  )
})

it("Close Tab in the menu closes the tab selected when it arrives", async () => {
  const { api, disconnected } = fakeApi()
  const { desktop, menu } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByRole("heading", { name: "Select a cluster" })
  // After subscribing, reselect the connected tab.
  fireEvent.click(screen.getByRole("tab", { name: "dev" }))

  act(() => menu.emit("closeTab"))

  await waitFor(() => expect(disconnected).toEqual(["c1"]))
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "New Tab",
  ])
})

it("opens a new tab from the menu and switches to the neighbouring tab, wrapping around", async () => {
  const { api } = fakeApi()
  const { desktop, menu } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  const selected = () => screen.getByRole("tab", { selected: true }).textContent

  act(() => menu.emit("newTab"))
  await waitFor(() => expect(selected()).toBe("New Tab"))
  expect(screen.getAllByRole("tab")).toHaveLength(2)

  act(() => menu.emit("nextTab"))
  expect(selected()).toBe("dev")
  act(() => menu.emit("previousTab"))
  expect(selected()).toBe("New Tab")
})

it("while connecting, Cancel stops waiting and returns to the picker, disconnecting a later connection", async () => {
  const { api, disconnected } = fakeApi()
  let finish = () => {}
  api.connect = (_source, context) =>
    new Promise((resolve) => {
      finish = () =>
        resolve({
          kind: "connected",
          connection: { id: "c1", context, server: "https://dev.example.com" },
        })
    })
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={fakeSettings().store}
    />,
  )
  await screen.findByDisplayValue("dev")
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await screen.findByText("Connecting…")
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))

  // Returns to the cluster picker, Cancel disappears, and focus moves to the now pressable Connect.
  const connect = screen.getByRole<HTMLButtonElement>("button", {
    name: "Connect",
  })
  expect(connect.disabled).toBe(false)
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull()
  await waitFor(() => expect(document.activeElement).toBe(connect))
  expect(
    screen.getByRole("combobox", { name: "Cluster" }).matches(":disabled"),
  ).toBe(false)

  await act(async () => finish())
  await waitFor(() => expect(disconnected).toEqual(["c1"]))
  expect(screen.getByRole("heading", { name: "Select a cluster" })).toBeTruthy()
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "New Tab",
  ])
})

it("only with two same-named context tabs, headings and the forward list add the API server host", async () => {
  const { api, portForwards } = fakeApi()
  const { desktop, opened } = fakeDesktopApi()
  // The default path and pasted kubeconfig have a context of the same name for different clusters.
  // Even if the kubeconfig server is rewritten after reading candidates, the heading shows the host
  // of the URL read at connect.
  api.listContexts = async () => ({
    contexts: [
      {
        name: "kind-kind",
        server: "https://before-reload.example.com",
        current: true,
        command: null,
      },
    ],
    missing: null,
    skipped: [],
  })
  const connect = api.connect
  api.connect = (source, ...rest) =>
    withConnection(connect(source, ...rest), {
      server:
        source.kind === "default"
          ? "https://127.0.0.1:52011"
          : "https://10.0.0.5:6443",
    })
  render(
    <App api={api} desktop={desktop} settingsStore={fakeSettings().store} />,
  )
  await screen.findByDisplayValue("kind-kind")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await screen.findByRole("cell", { name: "pods-1" })
  // While there is only one, the heading is as before.
  expect(screen.getByRole("tab", { name: "kind-kind" })).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  fireEvent.click(await screen.findByRole("button", { name: "Pasted text" }))
  fireEvent.change(
    screen.getByRole("textbox", { name: "Kubeconfig contents" }),
    { target: { value: "apiVersion: v1" } },
  )
  fireEvent.click(screen.getByRole("button", { name: "Load" }))
  await screen.findByDisplayValue("kind-kind")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))

  const first = await screen.findByRole("tab", {
    name: "kind-kind (127.0.0.1:52011)",
  })
  expect(first.getAttribute("title")).toBe("kind-kind (127.0.0.1:52011)")
  expect(
    screen.getByRole("tab", { name: "kind-kind (10.0.0.5:6443)" }),
  ).toBeTruthy()
  expect(
    screen.getByRole("button", { name: "Close kind-kind (10.0.0.5:6443)" }),
  ).toBeTruthy()

  act(() =>
    portForwards.set([
      {
        id: 7,
        connectionId: "c2",
        namespace: "default",
        target: { kind: "/Pod", name: "web" },
        pod: "web",
        port: 80,
        localPort: 8081,
        tcpConnections: 0,
        error: null,
        failures: 0,
        lastFailure: null,
      },
    ]),
  )
  fireEvent.click(screen.getByRole("button", { name: "1 port forward" }))
  const list = await screen.findByRole("list", { name: "Port forwards" })
  expect(list.textContent).toContain("kind-kind (10.0.0.5:6443) · default")
  expect(list.textContent).toContain("127.0.0.1:8081 → pod/web:80")

  // Can also choose https from the menu in the status bar list and open.
  fireEvent.click(
    within(list).getByRole("button", {
      name: "Open in browser 127.0.0.1:8081",
    }),
  )
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "https://127.0.0.1:8081" }),
  )
  await waitFor(() => expect(opened).toEqual(["https://127.0.0.1:8081"]))
})

it("an EKS context name shows only the cluster name in the heading, with the full text on hover", async () => {
  const { api } = fakeApi()
  const arn = "arn:aws:eks:ap-northeast-1:123456789012:cluster/prod"
  api.listContexts = async () => ({
    contexts: [
      {
        name: arn,
        server: "https://aaa.gr7.ap-northeast-1.eks.amazonaws.com",
        current: true,
        command: null,
      },
    ],
    missing: null,
    skipped: [],
  })
  render(
    <App
      api={api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={fakeSettings().store}
    />,
  )
  await screen.findByDisplayValue(/^arn:aws:eks/)
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await screen.findByRole("cell", { name: "pods-1" })

  const tab = screen.getByRole("tab", { name: "prod" })
  expect(tab.getAttribute("title")).toBe(arn)
  expect(screen.getByRole("button", { name: "Close prod" })).toBeTruthy()
})

it("connecting with a context namespace puts it in the search box and reads list and usage from that URL at once", async () => {
  const { api, listed } = fakeApi()
  const connect = api.connect
  api.connect = (...args) =>
    withConnection(connect(...args), { namespace: "team-a" })
  const metrics: (string | undefined)[] = []
  const podMetrics = api.podMetrics
  api.podMetrics = async (connectionId, namespace) => {
    metrics.push(namespace)
    return podMetrics(connectionId, namespace)
  }
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  expect(box.value).toBe("kind=Pod namespace=team-a ")
  expect(screen.getByRole("cell", { name: "team-a" })).toBeTruthy()
  // Never read with all-namespace URLs (rejected for a user with permission only within a
  // namespace).
  expect(listed).toEqual(["c1:team-a/pods"])
  await waitFor(() => expect(metrics).toEqual(["team-a"]))

  // Clearing namespace= with × re-reads with all-namespace URLs, and usage is read for all
  // namespaces too. The default is not restored.
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }))
  await waitFor(() => expect(listed).toEqual(["c1:team-a/pods", "c1:pods"]))
  await waitFor(() => expect(metrics).toEqual(["team-a", undefined]))
  expect(box.value).toBe("kind=Pod ")
})

it("without a context namespace, the search box has only kind=Pod and reads all-namespace URLs", async () => {
  const { api, listed } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  expect(box.value).toBe("kind=Pod ")
  expect(listed).toEqual(["c1:pods"])
})

it("choosing Nodes with the context namespace set reads the cluster URL and shows rows without namespace=", async () => {
  const { api, listed } = fakeApi()
  const connect = api.connect
  api.connect = (...args) =>
    withConnection(connect(...args), { namespace: "team-a" })
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "Nodes" }))
  // Do not build a namespace URL (team-a/nodes).
  await waitFor(() => expect(listed).toEqual(["c1:team-a/pods", "c1:nodes"]))
  // Like kubectl get nodes -n team-a, namespace= is not applied to kinds without namespaces. The
  // text stays, so returning to Pods restores the filter.
  expect(
    screen.getByRole<HTMLInputElement>("combobox", { name: "Search resources" })
      .value,
  ).toBe("kind=Node namespace=team-a ")
  await waitFor(() =>
    expect(screen.getAllByRole("row").length).toBeGreaterThan(1),
  )
  expect(screen.queryByText("No matches in Nodes")).toBeNull()
})
