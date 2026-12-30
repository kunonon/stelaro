import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { fakeApi, MAP, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

const ready = (status: "True" | "False") => [{ type: "Ready", status }]
const podRow = (name: string, status: string, object: unknown) => ({
  key: `uid-${name}`,
  name,
  namespace: "shop",
  cells: [name, status === "Running" ? "1/1" : "0/1", status],
  object,
})

const ROWS = [
  podRow("pods-1", "Running", {
    status: { phase: "Running", conditions: ready("True") },
  }),
  podRow("web-1", "ImagePullBackOff", {
    spec: { containers: [{ name: "app", image: "nginx:nope" }] },
    status: {
      phase: "Pending",
      conditions: ready("False"),
      containerStatuses: [
        {
          name: "app",
          ready: false,
          state: {
            waiting: { reason: "ImagePullBackOff", message: "not found" },
          },
        },
      ],
    },
  }),
  // The second and third stopped by the same cause as web-1.
  podRow("web-2", "ImagePullBackOff", {
    spec: { containers: [{ name: "app", image: "nginx:nope" }] },
    status: {
      phase: "Pending",
      conditions: ready("False"),
      containerStatuses: [
        {
          name: "app",
          ready: false,
          state: {
            waiting: { reason: "ImagePullBackOff", message: "not found" },
          },
        },
      ],
    },
  }),
  podRow("web-3", "ImagePullBackOff", {
    spec: { containers: [{ name: "app", image: "nginx:nope" }] },
    status: {
      phase: "Pending",
      conditions: ready("False"),
      containerStatuses: [
        {
          name: "app",
          ready: false,
          state: {
            waiting: { reason: "ImagePullBackOff", message: "not found" },
          },
        },
      ],
    },
  }),
  podRow("oom-1", "Running", {
    status: {
      phase: "Running",
      conditions: ready("True"),
      containerStatuses: [
        {
          name: "app",
          ready: true,
          state: { running: {} },
          lastState: {
            terminated: {
              reason: "OOMKilled",
              exitCode: 137,
              finishedAt: "2026-01-01T00:00:00Z",
            },
          },
        },
      ],
    },
  }),
]

async function openPods(
  rows: ReturnType<typeof podRow>[] = ROWS,
  podMetrics?: ClusterApi["podMetrics"],
) {
  const { api } = fakeApi()
  if (podMetrics) api.podMetrics = podMetrics
  const listResources = api.listResources
  api.listResources = async (...args) =>
    args[1].kind === "Pod"
      ? {
          columns: ["Name", "Ready", "Status"],
          rows,
          truncated: false,
        }
      : listResources(...args)
  await openCluster(api)
}

const rowNames = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[0].textContent)

const focusedName = () => document.activeElement?.textContent

it("shows the attention count; pressing goes to the next row, and N and Shift+N on rows move back and forth", async () => {
  await openPods()

  fireEvent.click(screen.getByRole("button", { name: "3 need attention" }))

  expect(focusedName()).toContain("web-1")
  const press = (key: string, shiftKey = false) =>
    fireEvent.keyDown(document.activeElement as HTMLElement, { key, shiftKey })
  press("n")
  expect(focusedName()).toContain("web-2")
  press("N", true)
  expect(focusedName()).toContain("web-1")
  // Wraps to the other end at an end.
  press("N", true)
  expect(focusedName()).toContain("web-3")
  press("n")
  expect(focusedName()).toContain("web-1")
})

it("the Pod list shows a Last exit column and can be filtered by lastexit:", async () => {
  await openPods()

  expect(screen.getByRole("columnheader", { name: "Last exit" })).toBeTruthy()
  expect(screen.getByText(/^OOMKilled \(app\) .+ ago$/)).toBeTruthy()

  fireEvent.change(screen.getByRole("combobox", { name: "Search resources" }), {
    target: { value: "lastexit:OOMKilled" },
  })

  expect(await screen.findByRole("cell", { name: "oom-1" })).toBeTruthy()
  expect(screen.queryByRole("cell", { name: "web-1" })).toBeNull()
})

it("the Last exit heading sorts by exit time, with Pods without a previous run last", async () => {
  const exited = (name: string, finishedAt: string) =>
    podRow(name, "Running", {
      status: {
        phase: "Running",
        containerStatuses: [
          {
            name: "app",
            lastState: { terminated: { reason: "Error", finishedAt } },
          },
        ],
      },
    })
  await openPods([
    ROWS[0],
    exited("old", "2026-01-01T00:00:00Z"),
    exited("new", "2026-01-02T00:00:00Z"),
  ])

  fireEvent.click(screen.getByRole("button", { name: "Last exit" }))
  const first = rowNames()
  fireEvent.click(screen.getByRole("button", { name: "Last exit" }))

  expect([first, rowNames()].sort()).toEqual([
    ["new", "old", "pods-1"],
    ["old", "new", "pods-1"],
  ])
})

it("choosing the Memory sort basis sorts by ratio descending, with undeterminable Pods last", async () => {
  const mebibyte = 1024 * 1024
  const sized = (name: string, limit: number | null) => ({
    ...podRow(name, "Running", {}),
    resources: {
      cpuRequest: null,
      cpuLimit: null,
      memoryRequest: null,
      memoryLimit: limit && limit * mebibyte,
    },
    containerLimits: limit
      ? [{ name: "app", cpuLimit: null, memoryLimit: limit * mebibyte }]
      : [],
  })
  // Usage is larger in order pods-1, loose, tight, and the ratio to limits is larger for tight than
  // loose.
  const used: Record<string, number> = { "pods-1": 300, loose: 200, tight: 90 }
  await openPods(
    [sized("pods-1", null), sized("loose", 1000), sized("tight", 100)],
    async () => ({
      pods: Object.entries(used).map(([name, memory]) => ({
        namespace: "shop",
        name,
        cpu: 1,
        memory: memory * mebibyte,
        containers: [{ name: "app", cpu: 1, memory: memory * mebibyte }],
      })),
      usageError: null,
      retryable: true,
    }),
  )
  await screen.findAllByRole("meter", { name: "Memory" })
  const choose = async (from: string, to: string) => {
    fireEvent.click(screen.getByRole("button", { name: from }))
    fireEvent.click(await screen.findByRole("menuitemradio", { name: to }))
  }

  await choose("Sort Memory by: Usage", "% of limits")
  expect(rowNames()).toEqual(["tight", "loose", "pods-1"])
  // The current sort basis is also conveyed by the button and heading names.
  expect(
    screen.getByRole("button", { name: "Sort Memory by: % of limits (% lim)" }),
  ).toBeTruthy()
  expect(
    screen.getByRole("columnheader", { name: "Memory, % of limits" }),
  ).toBeTruthy()

  // Even in ascending order, Pods without a determinable ratio are last.
  for (let turn = 0; turn < 3 && rowNames()[0] !== "loose"; turn += 1)
    fireEvent.click(screen.getByRole("button", { name: "Memory" }))
  expect(rowNames()).toEqual(["loose", "tight", "pods-1"])
})

it("By cause in View lists unstarted Pods by cause and opening one leads to Pod details", async () => {
  await openPods()

  fireEvent.click(screen.getByRole("button", { name: "View" }))
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "By cause" }),
  )

  expect(screen.getByText("3 stuck Pods, 1 cause")).toBeTruthy()
  const cause = screen.getByRole("button", {
    name: "Cannot pull image nginx:nope: not found",
    description: "3 Pods",
  })
  fireEvent.click(cause)
  expect(screen.getByRole("button", { name: "shop/web-1" })).toBeTruthy()
  // The table is not shown, so no attention count is shown.
  expect(screen.queryByRole("button", { name: "3 need attention" })).toBeNull()
})

it("What they share on the map shows a cause spanning two workloads; pressing the row filters to matching Pods", async () => {
  const { api } = fakeApi()
  // web-b of web and the standalone db fail to pull the same image.
  api.clusterMap = async () => ({
    ...MAP,
    pods: MAP.pods.map((pod) =>
      pod.name === "web-b" || pod.name === "db"
        ? {
            ...pod,
            status: "ImagePullBackOff",
            ready: "0/1",
            unready: ROWS[1].object,
          }
        : pod,
    ),
  })
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))

  fireEvent.click(
    await screen.findByRole("button", { name: "What they share" }),
  )
  const rows = screen.getByRole("list", { name: "Shared causes" })
  fireEvent.click(
    within(rows).getByRole("button", {
      name: /Cannot pull image nginx:nope: not found: 2 of 2 not-ready Pods/,
    }),
  )

  expect(
    await screen.findByRole("button", { name: /Cause: Cannot pull image/ }),
  ).toBeTruthy()
  expect(screen.queryByRole("button", { name: /^Pod web-a:/ })).toBeNull()
  expect(screen.getByRole("button", { name: /^Pod web-b:/ })).toBeTruthy()

  // Removing the filter also reverts Problems only, which was turned on with it.
  const problems = screen.getByRole("button", { name: "Problems only" })
  expect(problems.getAttribute("aria-pressed")).toBe("true")
  fireEvent.click(screen.getByRole("button", { name: /Cause: Cannot pull/ }))
  expect(problems.getAttribute("aria-pressed")).toBe("false")
  expect(
    await screen.findByRole("button", { name: /^Pod web-a:/ }),
  ).toBeTruthy()
})

it("if problems drop to one while What they share is selected, moves focus to the count text", async () => {
  const { api } = fakeApi()
  const failing = (names: string[]) => ({
    ...MAP,
    pods: MAP.pods.map((pod) =>
      names.includes(pod.name)
        ? {
            ...pod,
            status: "ImagePullBackOff",
            ready: "0/1",
            unready: ROWS[1].object,
          }
        : pod,
    ),
  })
  let names = ["web-b", "db"]
  api.clusterMap = async () => failing(names)
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const button = await screen.findByRole("button", { name: "What they share" })
  button.focus()

  names = ["web-b"]
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await waitFor(() => expect(button.isConnected).toBe(false))

  expect(document.activeElement?.textContent).toMatch(/workloads$/)
})
