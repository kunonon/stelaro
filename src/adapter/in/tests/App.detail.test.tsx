import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { USAGE_REFRESH_MS } from "@/adapter/in/hooks/usePodUsage"
import {
  fakeApi,
  last,
  logLines,
  manifestText,
  nextFrame,
  openCluster,
  reviewAndSave,
} from "@/adapter/in/tests/fake-cluster-api"
import type { ClusterApi, LogEvent } from "@/port/cluster-api"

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

it("selecting a row opens the detail pane from the right with overview and events", async () => {
  const { api, listed } = fakeApi()
  await openCluster(api)

  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))

  const pane = await screen.findByRole("dialog")
  expect(pane.textContent).toContain("pods-1")
  expect(pane.textContent).toContain("Pod in kube-system")
  // The overview shows the status and containers.
  await screen.findByText("Running")
  expect(screen.getByRole("cell", { name: "nginx:latest" })).toBeTruthy()

  fireEvent.click(screen.getByRole("tab", { name: "Events" }))
  await screen.findByRole("cell", { name: "Started container app" })
  // Events are read within the resource's namespace, filtered by uid.
  expect(listed).toContain(
    "c1:kube-system/events?involvedObject.uid=uid-of-body",
  )
})

it("the Pod overview shows usage, requests and limits per container", async () => {
  const { api } = fakeApi()
  const read: string[] = []
  const podResourceUsage = api.podResourceUsage
  api.podResourceUsage = (connectionId, namespace, name) => {
    read.push(`${namespace}/${name}`)
    return podResourceUsage(connectionId, namespace, name)
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")

  const resources = await screen.findByRole("meter", { name: "CPU of app" })
  expect(resources.getAttribute("aria-valuetext")).toBe(
    "Usage 250m · Requests 100m · Limits 500m",
  )
  const row = resources.closest("tr") as HTMLElement
  expect(
    [...row.querySelectorAll("td")].map((cell) => cell.textContent),
  ).toEqual(["app", "250m", "100m", "500m", "128Mi", "64Mi", "—"])
  expect(read).toEqual(["kube-system/pods-1"])

  // Not read while the overview is not shown.
  fireEvent.click(screen.getByRole("tab", { name: "Events" }))
  expect(read).toHaveLength(1)
})

it("even if usage cannot be read, shows requests and limits with the reason", async () => {
  const { api } = fakeApi()
  const podResourceUsage = api.podResourceUsage
  api.podResourceUsage = async (connectionId, namespace, name) => {
    const usage = await podResourceUsage(connectionId, namespace, name)
    const unread = { ...usage.total, cpu: null, memory: null }
    return {
      containers: [{ name: "app", sidecar: false, ...unread }],
      total: unread,
      usageError: "the server could not find the requested resource",
      retryable: false,
    }
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))

  expect(
    await screen.findByText(
      "Usage is not available: the server could not find the requested resource",
    ),
  ).toBeTruthy()
  const table = screen
    .getByRole("columnheader", { name: "CPU requests" })
    .closest("table") as HTMLElement
  const row = within(table).getByRole("cell", { name: "app" }).closest("tr")
  expect(
    [...(row as HTMLElement).querySelectorAll("td")].map(
      (cell) => cell.textContent,
    ),
  ).toEqual(["app", "—", "100m", "500m", "—", "64Mi", "—"])
})

it("if detail usage fails unfixably it is not re-read, and pressing the detail Refresh reads again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { api } = fakeApi()
    let reads = 0
    const podResourceUsage = api.podResourceUsage
    api.podResourceUsage = async (connectionId, namespace, name) => {
      reads += 1
      const usage = await podResourceUsage(connectionId, namespace, name)
      return { ...usage, usageError: "forbidden", retryable: false }
    }
    await openCluster(api)
    fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
    await screen.findByText("Usage is not available: forbidden")
    await act(() => vi.advanceTimersByTimeAsync(USAGE_REFRESH_MS * 3))
    expect(reads).toBe(1)

    const pane = screen.getByRole("dialog")
    fireEvent.click(within(pane).getByRole("button", { name: "Refresh" }))
    await waitFor(() => expect(reads).toBe(2))
    await act(() => vi.advanceTimersByTimeAsync(USAGE_REFRESH_MS * 3))
    expect(reads).toBe(2)
  } finally {
    // Clean up the pane and flush the timers left on the fake clock while still fake, then restore.
    // Restoring without flushing makes later tests in this file time out.
    cleanup()
    await vi.runOnlyPendingTimersAsync()
    vi.useRealTimers()
  }
})

it("logs are followed only while the Logs tab is open and stop when closed", async () => {
  const { api, logs, stoppedLogs } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")

  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  const box = await screen.findByRole("log")
  await waitFor(() => expect(screen.getByText("Streaming…")).toBeTruthy())
  act(() => logs.emit({ kind: "lines", lines: logLines("first", "second") }))
  await nextFrame()
  expect(box.textContent).toBe("first\nsecond")
  // The whole text is replaced on each line, so it is not announced to screen readers.
  expect(box.getAttribute("aria-live")).toBe("off")

  // Switching to another tab stops following.
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  await waitFor(() => expect(stoppedLogs).toEqual(["pods-1"]))
})

it("logs can toggle wrapping and auto-scroll to the end, and choices carry over across tabs", async () => {
  const { api, logs } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  const box = await screen.findByRole("log")
  await waitFor(() => expect(screen.getByText("Streaming…")).toBeTruthy())
  const pressed = (name: string) =>
    screen.getByRole("button", { name }).getAttribute("aria-pressed")
  const checked = (name: string) =>
    (screen.getByRole("checkbox", { name }) as HTMLInputElement).checked
  // jsdom does not compute layout, so fix the content height.
  Object.defineProperty(box, "scrollHeight", { configurable: true, value: 500 })

  // No wrapping by default, and it moves to the end each time a new line arrives.
  // jsdom does not compute CSS, so check wrapping and separator lines by the added class names.
  expect(pressed("Auto-scroll")).toBe("true")
  expect(box.className).not.toContain("whitespace-pre-wrap")
  act(() => logs.emit({ kind: "lines", lines: logLines("first") }))
  await nextFrame()
  expect(box.scrollTop).toBe(500)

  // With auto-scroll off, the position being read further back does not move.
  fireEvent.click(screen.getByRole("button", { name: "Auto-scroll" }))
  box.scrollTop = 120
  act(() => logs.emit({ kind: "lines", lines: logLines("second") }))
  await nextFrame()
  expect(box.scrollTop).toBe(120)
  // Turning it on again moves to the end immediately.
  fireEvent.click(screen.getByRole("button", { name: "Auto-scroll" }))
  expect(box.scrollTop).toBe(500)

  await openLogDisplay()
  expect(checked("Wrap lines")).toBe(false)
  fireEvent.click(screen.getByRole("checkbox", { name: "Wrap lines" }))
  expect(box.className).toContain("whitespace-pre-wrap")

  // No separator lines by default. When on, each line becomes an element with an underline.
  expect(checked("Line separators")).toBe(false)
  const rows = [...(box.firstElementChild?.children ?? [])]
  expect(rows.map((row) => row.textContent)).toEqual(["first", "second"])
  expect(rows.some((row) => row.className.includes("border-b"))).toBe(false)
  fireEvent.click(screen.getByRole("checkbox", { name: "Line separators" }))
  expect(rows.every((row) => row.className.includes("border-b"))).toBe(true)

  // Timestamps are not shown by default. When on, they appear at the start of lines whose time is
  // known. For a Pod itself, Pod names cannot be chosen.
  act(() =>
    logs.emit({
      kind: "lines",
      lines: [{ time: "2026-12-06T10:00:00.000000000Z", text: "third" }],
    }),
  )
  await nextFrame()
  const timestamps = screen.getByRole("combobox", { name: "Timestamps" })
  expect((timestamps as HTMLSelectElement).value).toBe("off")
  expect(box.textContent).toBe("firstsecondthird")
  fireEvent.change(timestamps, { target: { value: "utc" } })
  expect(
    [...(box.firstElementChild?.children ?? [])].map((row) => row.textContent),
  ).toEqual(["first", "second", "2026-12-06T10:00:00.000000000Z third"])
  expect(screen.queryByRole("checkbox", { name: "Pod names" })).toBeNull()

  // The choice remains even after closing the pane and opening a resource of another kind.
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  await screen.findByRole("log")
  await openLogDisplay()
  expect(checked("Wrap lines")).toBe(true)
  expect(checked("Line separators")).toBe(true)
  expect(
    (screen.getByRole("combobox", { name: "Timestamps" }) as HTMLSelectElement)
      .value,
  ).toBe("utc")
  expect(screen.getByRole("log").className).toContain("whitespace-pre-wrap")
})

// Opens the log display choices.
async function openLogDisplay() {
  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  return screen.findByRole("dialog", { name: "Log display" })
}

// Opens a Deployment's Logs tab. The caller decides only the list of its Pods (read filtered by
// labels).
async function openDeploymentLogs(
  api: ClusterApi,
  listPods: (
    original: () => ReturnType<ClusterApi["listResources"]>,
  ) => ReturnType<ClusterApi["listResources"]>,
) {
  const base = api.listResources
  api.listResources = (connectionId, kind, ...selectors) =>
    selectors[1]
      ? listPods(() => base(connectionId, kind, ...selectors))
      : base(connectionId, kind, ...selectors)
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
}

it("shows loading while reading the list of Pods under it, and removes it when done", async () => {
  const { api } = fakeApi()
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await openDeploymentLogs(api, async (original) => {
    await gate
    return original()
  })

  expect(await screen.findByText("Loading pods…")).toBeTruthy()
  expect(screen.queryByText("No pods found for this resource")).toBeNull()
  release()
  await screen.findByRole("combobox", { name: "Pod" })
  await waitFor(() => expect(screen.queryByText("Loading pods…")).toBeNull())
})

it("when there are no Pods under it, says there are none and keeps the select", async () => {
  const { api } = fakeApi()
  await openDeploymentLogs(api, async () => ({
    columns: ["Namespace", "Name"],
    rows: [],
    truncated: false,
  }))

  expect(
    await screen.findByText("No pods found for this resource"),
  ).toBeTruthy()
  expect(screen.queryByText("Loading pods…")).toBeNull()
  // Keep the entry for adding logs of other workloads.
  expect(
    [
      ...screen.getByRole<HTMLSelectElement>("combobox", { name: "Pod" })
        .options,
    ].map(({ textContent }) => textContent),
  ).toEqual(["All pods", "Add workloads…"])
})

it("when the list of Pods under it cannot be read, shows only the reason and does not say there are none", async () => {
  const { api } = fakeApi()
  await openDeploymentLogs(api, async () => {
    throw "pods is forbidden"
  })

  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toBe("Pods is forbidden")
  expect(screen.queryByText("No pods found for this resource")).toBeNull()
  expect(screen.queryByText("Loading pods…")).toBeNull()
})

it("a Deployment follows its Pods together, and one can also be chosen to follow", async () => {
  const { api, listed, logs, startedLogs, stoppedLogs } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))

  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  // Lists the Pods matching the selector in the same namespace, and follows all of them by default.
  const pod = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "Pod",
  })
  expect(listed).toContain("c1:kube-system/pods?app=web")
  expect(pod.value).toBe("")
  expect(pod.selectedOptions[0].textContent).toBe("All pods")
  await waitFor(() => expect(startedLogs).toEqual(["web-1", "web-2"]))
  const emit = (name: string, event: LogEvent) =>
    act(() => logs.byPod.get(name)?.(event))

  // Merged in time order, with the Pod name at the start of each line.
  emit("web-2", {
    kind: "lines",
    lines: [{ time: "2026-12-06T10:00:02.000000000Z", text: "from web-2" }],
  })
  emit("web-1", {
    kind: "lines",
    lines: [{ time: "2026-12-06T10:00:01.000000000Z", text: "from web-1" }],
  })
  await nextFrame()
  const box = screen.getByRole("log")
  expect(box.textContent).toBe("[web-1] from web-1\n[web-2] from web-2")
  // Pod names can be turned off.
  await openLogDisplay()
  fireEvent.click(screen.getByRole("checkbox", { name: "Pod names" }))
  expect(
    [...(box.firstElementChild?.children ?? [])].map((row) => row.textContent),
  ).toEqual(["from web-1", "from web-2"])

  // If a Pod is reconnecting, shows the reason, and removes it once reconnected.
  emit("web-2", { kind: "reconnecting", error: "connection reset" })
  expect(screen.getByText("Reconnecting…")).toBeTruthy()
  expect(screen.getByText("web-2: connection reset")).toBeTruthy()
  emit("web-2", { kind: "resumed" })
  expect(screen.getByText("Streaming…")).toBeTruthy()
  expect(screen.queryByText("web-2: connection reset")).toBeNull()

  // Choosing one Pod stops the merged follow and follows the chosen Pod from the start. Pod names
  // can no longer be chosen.
  fireEvent.change(pod, { target: { value: "web-2" } })
  await waitFor(() => expect(startedLogs).toEqual(["web-1", "web-2", "web-2"]))
  expect(stoppedLogs).toEqual(["web-1", "web-2"])
  expect(screen.getByRole("log").textContent).toBe("Waiting for log lines…")
  expect(screen.queryByRole("checkbox", { name: "Pod names" })).toBeNull()
})

it("shows only the reason when Pods cannot be read, and says there are none only when there are none", async () => {
  const { api } = fakeApi()
  const baseList = api.listResources
  let failPods = true
  api.listResources = async (connectionId, kind, ...selectors) => {
    const table = await baseList(connectionId, kind, ...selectors)
    if (!selectors[1]) return table
    if (failPods) throw "pods is forbidden"
    return { ...table, rows: [] }
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))

  // It was merely unreadable, so do not say there are no Pods.
  expect(await screen.findByText("Pods is forbidden")).toBeTruthy()
  expect(screen.getByRole("log").textContent).toBe("")

  // Say there are none only when it was read and there is not a single Pod.
  failPods = false
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  await waitFor(() =>
    expect(screen.getByRole("log").textContent).toBe(
      "No pods found for this resource",
    ),
  )
  expect(screen.queryByText("pods is forbidden")).toBeNull()
})

it("until the Pods under it are read, shows loading and does not say there are none", async () => {
  const { api } = fakeApi()
  const baseList = api.listResources
  let listPods = () => {}
  api.listResources = async (connectionId, kind, ...selectors) => {
    const table = await baseList(connectionId, kind, ...selectors)
    if (!selectors[1]) return table
    await new Promise<void>((resolve) => (listPods = resolve))
    return { ...table, rows: [] }
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))

  await waitFor(() =>
    expect(screen.getByRole("log").textContent).toBe("Loading pods…"),
  )
  act(() => listPods())
  await waitFor(() =>
    expect(screen.getByRole("log").textContent).toBe(
      "No pods found for this resource",
    ),
  )
})

it("if the follow ends with no lines, does not say more are coming", async () => {
  const { api, logs } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  const box = await screen.findByRole("log")
  await waitFor(() => expect(screen.getByText("Streaming…")).toBeTruthy())
  expect(box.textContent).toBe("Waiting for log lines…")

  act(() => logs.emit({ kind: "end", error: null }))
  expect(screen.getByText("Stream ended")).toBeTruthy()
  expect(box.textContent).toBe("No log lines")
})

it("with separator lines, empty lines are still kept as one line", async () => {
  const { api, logs } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  const box = await screen.findByRole("log")
  await waitFor(() => expect(screen.getByText("Streaming…")).toBeTruthy())
  await openLogDisplay()
  fireEvent.click(screen.getByRole("checkbox", { name: "Line separators" }))

  act(() =>
    logs.emit({ kind: "lines", lines: logLines("first", "", "second") }),
  )
  await nextFrame()
  // Empty lines get a zero-width character to keep their height.
  expect(
    [...(box.firstElementChild?.children ?? [])].map((row) => row.textContent),
  ).toEqual(["first", "\u200b", "second"])
})

it("with separator lines, a late earlier-timed line leaves drawn line elements as the same lines", async () => {
  const { api, logs } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  const box = await screen.findByRole("log")
  await waitFor(() => expect(screen.getByText("Streaming…")).toBeTruthy())
  await openLogDisplay()
  fireEvent.click(screen.getByRole("checkbox", { name: "Line separators" }))
  const rows = () => [...(box.firstElementChild?.children ?? [])]

  act(() =>
    logs.emit({
      kind: "lines",
      lines: [{ time: "2026-12-06T10:00:02.000000000Z", text: "later" }],
    }),
  )
  await nextFrame()
  const later = rows()[0]

  act(() =>
    logs.emit({
      kind: "lines",
      lines: [{ time: "2026-12-06T10:00:01.000000000Z", text: "earlier" }],
    }),
  )
  await nextFrame()
  expect(rows().map((row) => row.textContent)).toEqual(["earlier", "later"])
  expect(rows()[1]).toBe(later)
})

it("if saving changes container names, follows the first container instead of the selected one", async () => {
  const { api, applied } = fakeApi()
  const baseGet = api.getResource
  api.getResource = async (connectionId, target) => {
    const object = (await baseGet(connectionId, target)) as object
    return target.kind.kind === "Deployment"
      ? {
          ...object,
          spec: {
            selector: { matchLabels: { app: "web" } },
            template: {
              spec: {
                containers: [
                  { name: "app", image: "nginx:1.27" },
                  { name: "sidecar", image: "envoy:1.30" },
                ],
              },
            },
          },
        }
      : object
  }
  const containers: (string | null)[] = []
  const baseStream = api.streamLogs
  api.streamLogs = (connectionId, target, onEvent) => {
    containers.push(target.container)
    return baseStream(connectionId, target, onEvent)
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  fireEvent.change(await screen.findByRole("combobox", { name: "Container" }), {
    target: { value: "sidecar" },
  })
  await waitFor(() => expect(containers[containers.length - 1]).toBe("sidecar"))

  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace("name: sidecar", "name: proxy") },
  })
  await reviewAndSave()
  await waitFor(() => expect(applied).toHaveLength(1))

  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLSelectElement>("combobox", { name: "Container" })
        .value,
    ).toBe("app"),
  )
  await waitFor(() => expect(containers[containers.length - 1]).toBe("app"))
})

it("re-reads the Pods under it when the Logs tab opens and when all follows have ended", async () => {
  const { api, listed, logs, startedLogs } = fakeApi()
  const base = api.listResources
  let names = ["web-1", "web-2"]
  api.listResources = async (connectionId, kind, ...selectors) => {
    // Returns the Pods at the time of the call.
    const current = names
    const table = await base(connectionId, kind, ...selectors)
    return selectors[1]
      ? {
          ...table,
          rows: current.map((name) => ({
            key: name,
            name,
            namespace: "kube-system",
            cells: ["kube-system", name],
          })),
        }
      : table
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  await waitFor(() => expect(listed).toContain("c1:kube-system/pods?app=web"))

  // While logs are not open, a rollout replaces the Pods.
  names = ["web-3"]
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  await waitFor(() => expect(startedLogs).toContain("web-3"))

  // When a followed Pod disappears and the follow ends, move to the new Pod.
  names = ["web-4"]
  act(() => logs.byPod.get("web-3")?.({ kind: "end", error: "not found" }))
  await waitFor(() => expect(startedLogs).toContain("web-4"))
})

it("lists running Pods before finished ones earlier in name order, keeping those out of the follow limit", async () => {
  const { api, startedLogs } = fakeApi()
  const base = api.listResources
  // Finished Pods come first in name order, and running Pods alone fill the follow limit (20).
  const running = Array.from(
    { length: 20 },
    (_, at) => `web-${String(at + 1).padStart(2, "0")}`,
  )
  const rows: [string, string, string][] = [
    ["a-done", "Completed", "0/1"],
    ...running.map((name): [string, string, string] => [
      name,
      "Running",
      "1/1",
    ]),
  ]
  api.listResources = async (connectionId, kind, ...selectors) =>
    selectors[1]
      ? {
          columns: ["Namespace", "Name", "Status", "Ready"],
          rows: rows.map(([name, status, ready]) => ({
            key: name,
            name,
            namespace: "kube-system",
            cells: ["kube-system", name, status, ready],
          })),
          truncated: false,
        }
      : base(connectionId, kind, ...selectors)
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))

  const pod = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "Pod",
  })
  await waitFor(() =>
    expect([...pod.options].map((option) => option.value)).toEqual([
      "",
      ...running,
      "a-done",
      // Add workloads…
      "add:",
    ]),
  )
  await waitFor(() => expect(startedLogs).toEqual(running))
})

it("the Events tab orders by last occurrence oldest first, omits Namespace and Object, and says it was cut", async () => {
  const { api } = fakeApi()
  const base = api.listResources
  api.listResources = async (connectionId, kind, ...selectors) =>
    kind.plural === "events"
      ? {
          columns: [
            "Namespace",
            "Last Seen",
            "Type",
            "Reason",
            "Object",
            "Message",
          ],
          rows: [
            ["e1", "2m", "Normal", "Pulled", "pod/pods-1", "newer"],
            ["e2", "1h5m", "Normal", "Scheduled", "pod/pods-1", "older"],
          ].map(([name, ...cells]) => ({
            key: name,
            name,
            namespace: "kube-system",
            cells: ["kube-system", ...cells],
          })),
          truncated: true,
        }
      : base(connectionId, kind, ...selectors)
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "Events" }))
  await screen.findByRole("cell", { name: "older" })

  const pane = screen.getByRole("dialog")
  const table = last(within(pane).getAllByRole("table"))
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["Last Seen", "Type", "Reason", "Message"])
  expect(
    within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.lastElementChild?.textContent),
  ).toEqual(["older", "newer"])
  expect(pane.textContent).toContain(
    "Only the first 2 events were read. Some events are not shown.",
  )
})

// Opens Logs in a Deployment's detail pane and proceeds until it starts following its Pods
// together.
// previous takes the Pods and containers that have a previous run (previousContainers of the list
// rows).
async function followDeploymentLogs(previous: Record<string, string[]> = {}) {
  const fake = fakeApi()
  const base = fake.api.listResources
  fake.api.listResources = async (connectionId, kind, ...selectors) => {
    const table = await base(connectionId, kind, ...selectors)
    return selectors[1]
      ? {
          ...table,
          rows: table.rows.map((row) =>
            previous[row.name]
              ? { ...row, previousContainers: previous[row.name] }
              : row,
          ),
        }
      : table
  }
  await openCluster(fake.api)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  await waitFor(() => expect(fake.startedLogs).toEqual(["web-1", "web-2"]))
  const emit = (name: string, event: LogEvent) =>
    act(() => fake.logs.byPod.get(name)?.(event))
  return { ...fake, emit }
}

it("if a Pod ended in failure, Retry restarts it, and for workloads also re-reads the Pods under it", async () => {
  const { listed, startedLogs, emit } = await followDeploymentLogs()
  const podLists = () =>
    listed.filter((entry) => entry === "c1:kube-system/pods?app=web").length

  emit("web-1", { kind: "end", error: "Unauthorized" })
  // While merged output follows other Pods it is not finished, but Retry is shown.
  expect(screen.getByText("Streaming…")).toBeTruthy()
  const before = podLists()
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  await waitFor(() => expect(startedLogs).toEqual(["web-1", "web-2", "web-1"]))
  await waitFor(() => expect(podLists()).toBe(before + 1))
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
})

it("when a container restarts while following, shows a divider line and re-reads the Pods under it", async () => {
  const { listed, emit } = await followDeploymentLogs()
  const podLists = () =>
    listed.filter((entry) => entry === "c1:kube-system/pods?app=web").length
  // Divider times are shown in the local time zone, so fix the test's time zone.
  vi.stubEnv("TZ", "UTC")
  await openLogDisplay()
  fireEvent.click(screen.getByRole("checkbox", { name: "Pod names" }))

  const before = podLists()
  emit("web-1", {
    kind: "restarted",
    at: "2026-12-06T10:00:02.000000000Z",
    missed: false,
    ended: null,
  })
  await nextFrame()
  expect(screen.getByRole("log").textContent).toBe(
    "── Container restarted at 2026-12-06 10:00:02.000 +00:00 · previous run: reason unknown ──",
  )
  await waitFor(() => expect(podLists()).toBe(before + 1))
  vi.unstubAllEnvs()
})

// The option to read the previous run. Cannot be chosen if there is none.
const previousRun = () => screen.getByRole("option", { name: /^Previous run/ })
const choosePreviousRun = () =>
  fireEvent.change(screen.getByRole("combobox", { name: "Log range" }), {
    target: { value: "previous" },
  })

it("Previous run reads only Pods with a previous run using previous, and is disabled when there is none", async () => {
  const { logTargets, startedLogs, stoppedLogs } = await followDeploymentLogs({
    "web-2": ["app"],
  })
  choosePreviousRun()
  await waitFor(() => expect(startedLogs).toEqual(["web-1", "web-2", "web-2"]))
  expect(stoppedLogs).toEqual(["web-1", "web-2"])
  expect(logTargets[logTargets.length - 1]).toMatchObject({
    pod: "web-2",
    container: "app",
    read: { kind: "previous" },
  })
  expect(
    screen.getByText(
      "Previous run of 1 of 2 pods. The others have not restarted.",
    ),
  ).toBeTruthy()

  // Choosing a Pod with no previous run returns to the current run, and the button is disabled.
  fireEvent.change(screen.getByRole("combobox", { name: "Pod" }), {
    target: { value: "web-1" },
  })
  await waitFor(() => expect(last(logTargets)).toMatchObject({ pod: "web-1" }))
  expect(last(logTargets).read).toEqual({ kind: "follow" })
  expect(previousRun()).toHaveProperty("disabled", true)
})

it("switching to another cluster tab with Logs open keeps following, and returning shows lines received meanwhile", async () => {
  const { startedLogs, stoppedLogs, emit } = await followDeploymentLogs()
  emit("web-1", {
    kind: "lines",
    lines: [{ time: "2026-12-06T10:00:01.000000000Z", text: "before" }],
  })
  await nextFrame()

  // Opens another cluster's tab and connects (as in openCluster, press after contexts have been
  // read).
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await waitFor(
    () => expect(screen.getAllByRole("tab", { name: /^dev/ })).toHaveLength(2),
    { timeout: 3000 },
  )
  emit("web-2", {
    kind: "lines",
    lines: [{ time: "2026-12-06T10:00:02.000000000Z", text: "hidden" }],
  })
  await nextFrame()
  // A hidden tab's log search does not take the key (false is returned if it does).
  expect(
    fireEvent.keyDown(document.body, { key: "f", code: "KeyF", metaKey: true }),
  ).toBe(true)

  fireEvent.click(screen.getAllByRole("tab", { name: /^dev/ })[0])
  await waitFor(() =>
    expect(screen.getByRole("log").textContent).toBe(
      "[web-1] before\n[web-2] hidden",
    ),
  )
  expect(startedLogs).toEqual(["web-1", "web-2"])
  expect(stoppedLogs).toEqual([])
})

it("Node detail shows the kubelet Lease, filters events by kind and name, and notes how they were filtered", async () => {
  const { api, listed } = fakeApi()
  // The fake port puts a namespace on rows of every kind. Real Node rows have no namespace.
  const listResources = api.listResources
  api.listResources = async (...args) => {
    const table = await listResources(...args)
    return args[1].kind === "Node"
      ? {
          ...table,
          rows: table.rows.map((row) => ({ ...row, namespace: null })),
        }
      : table
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Nodes" }))
  fireEvent.click(await screen.findByRole("cell", { name: "nodes-1" }))

  await screen.findByText(/^Renewed .+ ago$/)
  fireEvent.click(screen.getByRole("tab", { name: "Events" }))
  await screen.findByRole("cell", { name: "Started container app" })
  expect(listed).toContain(
    "c1:events?involvedObject.kind=Node,involvedObject.name=nodes-1,involvedObject.namespace=",
  )
  expect(
    screen.getByText(
      "Matched by node name, so events from an earlier node with the same name may be included.",
    ),
  ).toBeTruthy()
})

it("while previous contents remain after a failed re-read, adds the last read time to the overview until it succeeds", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  expect(screen.queryByText(/^Showing what was read at/)).toBeNull()

  const getResource = api.getResource
  api.getResource = async () => {
    throw "timed out"
  }
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await screen.findByText(
    /^Showing what was read at \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.$/,
  )
  expect(screen.getByText("Running")).toBeTruthy()
  expect(screen.getByText("Timed out")).toBeTruthy()

  api.getResource = getResource
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await waitFor(() =>
    expect(screen.queryByText(/^Showing what was read at/)).toBeNull(),
  )
})

it("log search text survives Pod and tab changes and resets for another resource. Escape clears it, else closes", async () => {
  const { startedLogs, emit } = await followDeploymentLogs()
  const field = () =>
    screen.getByRole("textbox", { name: "Find in logs" }) as HTMLInputElement
  emit("web-1", { kind: "lines", lines: logLines("GET /", "timeout") })
  await nextFrame()
  // The key that goes to the search box (fakeDesktopApi's OS is macOS).
  fireEvent.keyDown(document.body, { key: "f", code: "KeyF", metaKey: true })
  expect(document.activeElement).toBe(field())
  fireEvent.change(field(), { target: { value: "timeout" } })
  fireEvent.click(screen.getByRole("button", { name: "Only matching lines" }))
  expect(await screen.findByText("1 match · 2 lines searched")).toBeTruthy()

  fireEvent.change(screen.getByRole("combobox", { name: "Pod" }), {
    target: { value: "web-2" },
  })
  await waitFor(() => expect(startedLogs).toHaveLength(3))
  expect(field().value).toBe("timeout")
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  expect(field().value).toBe("timeout")
  expect(
    screen
      .getByRole("button", { name: "Only matching lines" })
      .getAttribute("aria-pressed"),
  ).toBe("true")

  // Opening the cheat sheet and closing with Escape does not close the pane.
  fireEvent.click(screen.getByRole("button", { name: "Search syntax" }))
  const syntax = await screen.findByRole("dialog", { name: "Search syntax" })
  fireEvent.keyDown(syntax, { key: "Escape" })
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Search syntax" })).toBeNull(),
  )

  field().focus()
  fireEvent.keyDown(field(), { key: "Escape" })
  expect(field().value).toBe("")
  // Make sure no late close request arrives.
  await nextFrame()
  expect(screen.getByRole("log")).toBeTruthy()

  fireEvent.change(field(), { target: { value: "timeout" } })
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  fireEvent.click(screen.getByRole("button", { name: "Pods" }))
  fireEvent.click(await screen.findByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  expect(field().value).toBe("")
  field().focus()
  fireEvent.keyDown(field(), { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("log")).toBeNull())
})
