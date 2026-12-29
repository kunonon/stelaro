import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { USAGE_REFRESH_MS } from "@/adapter/in/hooks/usePodUsage"
import {
  fakeApi,
  fakeSettings,
  last,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"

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

it("the Pod list shows CPU and memory usage as horizontal bars", async () => {
  const { api } = fakeApi()
  await openCluster(api)

  // Draws the ratio to limits (1000m) as a bar, with usage written on the right.
  const cpu = await screen.findByRole("meter", { name: "CPU" })
  expect(cpu.getAttribute("aria-valuenow")).toBe("25")
  expect(cpu.getAttribute("aria-valuetext")).toBe(
    "Usage 250m · Requests 500m · Limits 1000m",
  )
  expect(screen.getByText("250m")).toBeTruthy()
  // Memory with neither requests nor limits shows no filled bar (role="meter"), but a dotted empty
  // frame and the usage.
  expect(screen.queryByRole("meter", { name: "Memory" })).toBeNull()
  expect(screen.getByText("128Mi")).toBeTruthy()

  // No columns are added to lists other than Pods.
  fireEvent.click(screen.getByRole("button", { name: "Services" }))
  await screen.findByRole("cell", { name: "services-1" })
  expect(screen.queryByRole("columnheader", { name: "CPU" })).toBeNull()
})

it("cells without a usage bar add announced text that there are no requests and limits", async () => {
  const { api } = fakeApi()
  await openCluster(api)

  await screen.findByRole("meter", { name: "CPU" })
  expect(screen.getByText("Usage 128Mi · No requests · No limits")).toBeTruthy()
})

it("a CPU column of kinds other than Pods is not treated as usage and shows and sorts its values", async () => {
  const { api } = fakeApi()
  const base = api.listResources
  api.listResources = async (connectionId, kind, ...selectors) =>
    kind.plural === "services"
      ? {
          columns: ["Name", "CPU"],
          rows: [
            ["svc-b", "2"],
            ["svc-a", "1"],
          ].map(([name, cpu]) => ({
            key: name,
            name,
            namespace: "default",
            cells: [name, cpu],
          })),
          truncated: false,
        }
      : base(connectionId, kind, ...selectors)
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "Services" }))
  await screen.findByRole("cell", { name: "svc-a" })
  const cpu = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.textContent)
  expect(cpu()).toEqual(["svc-b2", "svc-a1"])

  fireEvent.click(screen.getByRole("button", { name: "CPU" }))
  expect(cpu()).toEqual(["svc-a1", "svc-b2"])
})

it("shows loading while first reading usage and removes it when done", async () => {
  const { api } = fakeApi()
  const base = api.podMetrics
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  api.podMetrics = async (connectionId) => {
    await gate
    return base(connectionId)
  }
  await openCluster(api)

  // Announce only once, with the visible text in the CPU and Memory headers.
  await screen.findByText("Reading CPU and memory usage…")
  expect(
    screen
      .getAllByText("Reading…")
      .map((note) => note.closest("th")?.querySelector("button")?.textContent),
  ).toEqual(["CPU", "Memory"])
  release()
  await screen.findByRole("meter", { name: "CPU" })
  expect(screen.queryByText("Reading CPU and memory usage…")).toBeNull()
  expect(screen.queryByText("Reading…")).toBeNull()
})

it("the reason usage could not be read is wrapped in full however long it is", async () => {
  const { api } = fakeApi()
  api.podMetrics = async () => {
    throw "metrics.k8s.io is forbidden: User cannot list resource pods in API group metrics.k8s.io at the cluster scope"
  }
  await openCluster(api)

  const note = await screen.findByText(/CPU and memory usage is unavailable/)
  expect(note.className).not.toContain("truncate")
  expect(note.className).toContain("break-words")
  expect(screen.queryByText("Reading CPU and memory usage…")).toBeNull()
})

it("on a cluster where usage cannot be read, shows the reason without the columns", async () => {
  const { api } = fakeApi()
  api.podMetrics = async () => {
    throw "metrics API is not available"
  }
  await openCluster(api)

  await screen.findByText(
    "CPU and memory usage is unavailable: metrics API is not available",
  )
  expect(screen.queryByRole("columnheader", { name: "CPU" })).toBeNull()
  expect(screen.getByRole("columnheader", { name: "Name" })).toBeTruthy()
})

it("if the list cannot be read for the same reason as usage, the reason is not repeated", async () => {
  const { api } = fakeApi()
  api.podMetrics = async () => {
    throw "connection refused"
  }
  await openCluster(api)
  await screen.findByText(
    "CPU and memory usage is unavailable: connection refused",
  )

  api.listResources = async () => {
    throw "connection refused"
  }
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await screen.findByText("Could not refresh Pods: connection refused")
  expect(screen.queryByText(/CPU and memory usage is unavailable/)).toBeNull()
})

it("pressing a header sorts by that column", async () => {
  const { api } = fakeApi()
  api.listResources = async () => ({
    columns: ["Name", "Age"],
    rows: [
      ["pods-1", "5d"],
      ["pods-2", "19m"],
      ["pods-3", "3h"],
    ].map(([name, age]) => ({
      key: name,
      name,
      namespace: "default",
      cells: [name, age],
    })),
    truncated: false,
  })
  await openCluster(api)
  const names = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("td")?.textContent)
  expect(names()).toEqual(["pods-1", "pods-2", "pods-3"])

  // Durations are compared by length, not as text.
  const age = screen.getByRole("button", { name: "Age" })
  fireEvent.click(age)
  expect(names()).toEqual(["pods-2", "pods-3", "pods-1"])
  const sortOf = () =>
    screen.getByRole("columnheader", { name: "Age" }).getAttribute("aria-sort")
  expect(sortOf()).toBe("ascending")

  fireEvent.click(age)
  expect(names()).toEqual(["pods-1", "pods-3", "pods-2"])
  expect(sortOf()).toBe("descending")

  // The third time returns to the order before sorting.
  fireEvent.click(age)
  expect(names()).toEqual(["pods-1", "pods-2", "pods-3"])
  expect(sortOf()).toBe("none")
})

it("CPU and Memory headers sort by usage value, not displayed text, with rows without usage always last", async () => {
  const { api } = fakeApi()
  // Compared as text, 1500m comes before 900m and 1.5Gi before 440Mi.
  api.listResources = async () => ({
    columns: ["Name"],
    rows: ["pods-1", "pod-a", "pod-b"].map((name) => ({
      key: name,
      name,
      namespace: "default",
      cells: [name],
    })),
    truncated: false,
  })
  const mebibyte = 1024 * 1024
  api.podMetrics = async () => ({
    pods: [
      { namespace: "default", name: "pod-a", cpu: 900, memory: 440 * mebibyte },
      {
        namespace: "default",
        name: "pod-b",
        cpu: 1500,
        memory: 1536 * mebibyte,
      },
    ],
    usageError: null,
    retryable: true,
  })
  await openCluster(api)
  await screen.findByRole("columnheader", { name: "CPU" })
  const names = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("td")?.textContent)
  const sortOf = (column: string) =>
    screen.getByRole("columnheader", { name: column }).getAttribute("aria-sort")
  expect(names()).toEqual(["pods-1", "pod-a", "pod-b"])

  for (const column of ["CPU", "Memory"]) {
    const header = screen.getByRole("button", { name: column })
    fireEvent.click(header)
    expect(names()).toEqual(["pod-a", "pod-b", "pods-1"])
    expect(sortOf(column)).toBe("ascending")

    fireEvent.click(header)
    expect(names()).toEqual(["pod-b", "pod-a", "pods-1"])
    expect(sortOf(column)).toBe("descending")

    fireEvent.click(header)
    expect(names()).toEqual(["pods-1", "pod-a", "pod-b"])
    expect(sortOf(column)).toBe("none")
  }
})

it("when usage becomes unreadable, hides CPU and Memory columns and restores the order of lists sorted by them", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { api } = fakeApi()
    api.listResources = async () => ({
      columns: ["Name"],
      rows: ["pods-1", "pod-a", "pod-b"].map((name) => ({
        key: name,
        name,
        namespace: "default",
        cells: [name],
      })),
      truncated: false,
    })
    let failing = false
    api.podMetrics = async () => {
      if (failing) throw "metrics API is not available"
      return {
        pods: [
          { namespace: "default", name: "pod-a", cpu: 900, memory: 1 },
          { namespace: "default", name: "pod-b", cpu: 1500, memory: 2 },
        ],
        usageError: null,
        retryable: true,
      }
    }
    await openCluster(api)
    await screen.findByRole("columnheader", { name: "CPU" })
    const names = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.querySelector("td")?.textContent)

    fireEvent.click(screen.getByRole("button", { name: "CPU" }))
    fireEvent.click(screen.getByRole("button", { name: "CPU" }))
    expect(names()).toEqual(["pod-b", "pod-a", "pods-1"])

    failing = true
    await act(() => vi.advanceTimersByTimeAsync(USAGE_REFRESH_MS))
    await screen.findByText(/CPU and memory usage is unavailable/)
    expect(screen.queryByRole("columnheader", { name: "CPU" })).toBeNull()
    expect(names()).toEqual(["pods-1", "pod-a", "pod-b"])
  } finally {
    vi.useRealTimers()
  }
})

it("with an unfixable usage failure, rows keep refreshing and usage is not re-read until Refresh is pressed", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { api } = fakeApi()
    let lists = 0
    const listResources = api.listResources
    api.listResources = (...args) => {
      lists += 1
      return listResources(...args)
    }
    let metrics = 0
    api.podMetrics = async () => {
      metrics += 1
      return { pods: [], usageError: "forbidden", retryable: false }
    }
    await openCluster(api)
    await screen.findByText("CPU and memory usage is unavailable: forbidden")
    const listed = lists

    await act(() => vi.advanceTimersByTimeAsync(USAGE_REFRESH_MS * 3))
    expect(lists).toBeGreaterThan(listed)
    expect(metrics).toBe(1)
    expect(
      screen.getByText("CPU and memory usage is unavailable: forbidden"),
    ).toBeTruthy()

    // Refresh reads once, and if it is again an unfixable failure, stops again.
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
    await waitFor(() => expect(metrics).toBe(2))
    await act(() => vi.advanceTimersByTimeAsync(USAGE_REFRESH_MS * 3))
    expect(metrics).toBe(2)
  } finally {
    vi.useRealTimers()
  }
})

it("choosing columns and their order applies to the list and saves to settings", async () => {
  const { api } = fakeApi()
  const settings = fakeSettings()
  await openCluster(api, settings.store)
  const headers = () =>
    screen.getAllByRole("columnheader").map((header) => header.textContent)
  expect(headers()).toEqual(["Namespace", "Name", "CPU", "Memory", "Last exit"])

  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  // The popover is announced as a named dialog.
  expect(await screen.findByRole("dialog", { name: "Display" })).toBeTruthy()
  fireEvent.click(await screen.findByRole("checkbox", { name: "Namespace" }))
  expect(headers()).toEqual(["Name", "CPU", "Memory", "Last exit"])

  fireEvent.click(screen.getByRole("button", { name: "Move Name down" }))
  expect(headers()).toEqual(["CPU", "Name", "Memory", "Last exit"])
  await waitFor(() =>
    expect(last(settings.saved).columns).toEqual({
      "/v1/pods": ["CPU", "Name", "Memory", "Last exit"],
    }),
  )

  // Results of the all-kinds search also show the same columns (CPU and Memory are not shown).
  fireEvent.change(screen.getByRole("combobox", { name: "Search resources" }), {
    target: { value: "pods-1" },
  })
  const results = await screen.findByRole("grid", { name: "Pods" })
  expect(
    Array.from(results.querySelectorAll("th")).map((th) => th.textContent),
  ).toEqual(["Name"])

  fireEvent.click(screen.getByRole("button", { name: "Clear search" }))
  await screen.findByRole("button", { name: "Display" })
  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  fireEvent.click(
    await screen.findByRole("button", { name: "Reset to default" }),
  )
  expect(headers()).toEqual(["Namespace", "Name", "CPU", "Memory", "Last exit"])
  await waitFor(() => expect(last(settings.saved).columns).toEqual({}))
})
