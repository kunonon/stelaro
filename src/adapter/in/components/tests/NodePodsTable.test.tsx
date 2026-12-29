import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { NodePodsTable } from "@/adapter/in/components/NodePodsTable"
import { nodeAllocation, podHolds } from "@/domain/allocation"
import type { ResourceTable } from "@/domain/resource"

afterEach(cleanup)

const MI = 1024 ** 2
const tableOf = (
  rows: [
    name: string,
    status: string,
    restarts: string,
    age: string,
    memory: string,
  ][],
): ResourceTable => ({
  columns: ["Namespace", "Name", "Ready", "Status", "Restarts", "Age"],
  rows: rows.map(([name, status, restarts, age, memory]) => ({
    key: name,
    name,
    namespace: "shop",
    cells: ["shop", name, "1/1", status, restarts, age],
    resources: {
      cpuRequest: null,
      cpuLimit: null,
      memoryRequest: Number.parseInt(memory, 10) * MI,
      memoryLimit: null,
    },
    object: {
      spec: {
        nodeName: "n1",
        containers: [{ resources: { requests: { memory } } }],
      },
      status: { phase: "Running" },
    },
  })),
  truncated: false,
})
const TABLE = tableOf([
  ["web-a", "Running", "2 (5m ago)", "3d", "512Mi"],
  ["web-b", "CrashLoopBackOff", "13 (1m ago)", "2h", "64Mi"],
  ["web-c", "Running", "0", "10m", "128Mi"],
])
const NODE = {
  metadata: { name: "n1" },
  status: { allocatable: { cpu: "4", memory: "2Gi", pods: "110" } },
}
const usagesOf = (memory: Record<string, number>) =>
  new Map(
    Object.entries(memory).map(([name, value]) => [
      `shop/${name}`,
      { namespace: "shop", name, cpu: 10, memory: value * MI },
    ]),
  )

type Props = ComponentProps<typeof NodePodsTable>
const element = ({
  table = TABLE,
  node = {},
  ...props
}: Partial<Omit<Props, "node">> & { node?: Partial<Props["node"]> } = {}) => (
  <NodePodsTable
    table={table}
    error=""
    onRetry={() => {}}
    onOpen={() => {}}
    {...props}
    node={{
      allocation: nodeAllocation(NODE, podHolds(table)),
      usage: new Map([["memory", 1024 * MI]]),
      usageError: "",
      podUsages: usagesOf({ "web-a": 500, "web-b": 100, "web-c": 400 }),
      podUsageError: "",
      truncated: false,
      showPods: () => {},
      refresh: () => {},
      ...node,
    }}
  />
)
const names = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.querySelector("td div")?.textContent)
const notes = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map(
      (row) => row.querySelector("td:nth-child(3) div:last-child")?.textContent,
    )
const sortBy = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }))
const eviction = () =>
  screen.getByRole("option", {
    name: "Likely eviction order",
  }) as HTMLOptionElement
const chooseOrder = (value: string) =>
  fireEvent.change(screen.getByLabelText("Order"), { target: { value } })

it("shows 7 columns, puts Namespace in a second line under the name, and initially sorts by Namespace", () => {
  const [a, ...others] = TABLE.rows
  const moved = { ...a, namespace: "zoo", cells: ["zoo", ...a.cells.slice(1)] }
  render(element({ table: { ...TABLE, rows: [moved, ...others] } }))
  expect(
    screen.getAllByRole("columnheader").map((header) => header.textContent),
  ).toEqual(["Name", "CPU", "Memory", "Ready", "Status", "Restarts", "Age"])
  expect(screen.getByText("web-a").closest("td")?.lastChild?.textContent).toBe(
    "zoo",
  )
  expect(names()).toEqual(["web-b", "web-c", "web-a"])
  const order = screen.getByLabelText("Order") as HTMLSelectElement
  sortBy("Name")
  expect(names()).toEqual(["web-a", "web-b", "web-c"])
  expect(order.selectedOptions[0].text).toBe("Column heading")
  chooseOrder("namespace")
  expect(names()).toEqual(["web-b", "web-c", "web-a"])
  expect(order.selectedOptions[0].text).toBe("Namespace")
})

it("shows at the top the sum of requests, usage, DaemonSet share, and the Pod count limit", () => {
  render(element())
  expect(
    screen
      .getByRole("meter", { name: "Memory of n1" })
      .getAttribute("aria-valuetext"),
  ).toBe("Usage 1.0Gi (50%) · Requested 704Mi (34%) · Allocatable 2.0Gi")
  expect(screen.getByText("3 of 110, 0 by DaemonSets")).toBeTruthy()
})

it("starts in Namespace order, API order within it, sorts by number and age when a heading is pressed, and keeps the chosen order across re-reads", () => {
  const { rerender } = render(element())
  expect(names()).toEqual(["web-a", "web-b", "web-c"])

  sortBy("Restarts")
  expect(names()).toEqual(["web-c", "web-a", "web-b"])
  sortBy("Age")
  expect(names()).toEqual(["web-c", "web-b", "web-a"])
  sortBy("Age")
  expect(names()).toEqual(["web-a", "web-b", "web-c"])
  expect(
    screen.getByRole("columnheader", { name: "Age" }).getAttribute("aria-sort"),
  ).toBe("descending")

  rerender(
    element({
      table: tableOf([
        ["web-d", "Pending", "0", "5s", "1Mi"],
        ["web-c", "Running", "0", "11m", "1Mi"],
        ["web-a", "Running", "2 (6m ago)", "3d", "1Mi"],
      ]),
    }),
  )
  expect(names()).toEqual(["web-a", "web-c", "web-d"])
  // The third time returns to the initial order.
  sortBy("Age")
  expect(names()).toEqual(["web-d", "web-c", "web-a"])
})

it("colors rows by the same rule as the Pod list, and opens the Pod when the row is pressed or with Enter", () => {
  const onOpen = vi.fn()
  render(element({ onOpen }))
  const row = screen.getByText("web-b").closest("tr") as HTMLElement
  expect(row.getAttribute("data-tone")).toBe("danger")
  fireEvent.click(row)
  fireEvent.keyDown(row, { key: "Enter" })
  expect(onOpen.mock.calls.map(([opened]) => opened.name)).toEqual([
    "web-b",
    "web-b",
  ])
})

it("sorts by requests overage when eviction order is chosen, writes the difference, and adds no numbers", () => {
  render(element())
  chooseOrder("eviction")
  expect(names()).toEqual(["web-c", "web-b", "web-a"])
  expect(notes()).toEqual([
    "Over request by 272Mi",
    "Over request by 36Mi",
    "Within request",
  ])
  expect(screen.getByText(/The kubelet measures usage on its own/)).toBeTruthy()
  chooseOrder("namespace")
  expect(names()).toEqual(["web-a", "web-b", "web-c"])
})

it("leaves the eviction order display when a heading sort is applied during it, and removes the heading sort when chosen again", () => {
  render(element())
  const order = screen.getByLabelText("Order") as HTMLSelectElement
  chooseOrder("eviction")
  sortBy("Name")
  expect(names()).toEqual(["web-a", "web-b", "web-c"])
  expect(order.value).toBe("column")
  expect(screen.queryByText(/The kubelet measures usage/)).toBeNull()
  chooseOrder("eviction")
  expect(names()).toEqual(["web-c", "web-b", "web-a"])
  expect(
    screen
      .getByRole("columnheader", { name: "Name" })
      .getAttribute("aria-sort"),
  ).not.toBe("ascending")
})

it("shows requests and sorts by them without usage, and disables eviction order with a reason", () => {
  render(element({ node: { podUsages: null, podUsageError: "no metrics" } }))
  expect(
    screen.getByText(
      "Usage is not available, so requests and limits are shown instead: no metrics",
    ),
  ).toBeTruthy()
  expect(screen.getByText("512Mi requested")).toBeTruthy()
  sortBy("Memory")
  expect(names()).toEqual(["web-b", "web-c", "web-a"])
  expect(eviction().disabled).toBe(true)
})

it("writes limits for Pods without usage too, without changing the display of Pods with usage", () => {
  const [a, b, c] = TABLE.rows
  const limited = {
    ...a,
    resources: {
      cpuRequest: null,
      cpuLimit: 500,
      memoryRequest: 512 * MI,
      memoryLimit: 1024 * MI,
    },
  }
  const table = { ...TABLE, rows: [limited, b, { ...c, resources: undefined }] }
  const cells = (name: string) =>
    [
      ...(screen.getByText(name).closest("tr")?.querySelectorAll("td") ?? []),
    ].map((cell) => [...cell.children].map((line) => line.textContent))
  const { rerender } = render(
    element({ table, node: { podUsages: null, podUsageError: "no metrics" } }),
  )
  expect(cells("web-a").slice(1, 3)).toEqual([
    ["No request", "500m limit"],
    ["512Mi requested", "1.0Gi limit"],
  ])
  expect(cells("web-b")[2]).toEqual(["64Mi requested", "No limit"])
  // If limits have not been read, do not write that there are none.
  expect(screen.getByText("web-c").closest("tr")?.textContent).not.toContain(
    "limit",
  )
  // When usage exists for only some Pods.
  rerender(element({ table, node: { podUsages: usagesOf({ "web-a": 500 }) } }))
  expect(screen.queryByText("1.0Gi limit")).toBeNull()
  chooseOrder("eviction")
  expect(screen.getByText("Usage unknown · No limit")).toBeTruthy()
})

it("shows no requests for finished Pods, which no longer reserve them", () => {
  const [row] = TABLE.rows
  const object = { ...(row.object as object), status: { phase: "Succeeded" } }
  render(
    element({
      table: { ...TABLE, rows: [{ ...row, object }] },
      node: { podUsages: new Map() },
    }),
  )
  expect(screen.queryByText("512Mi requested")).toBeNull()
  expect(screen.getAllByText("—")).toHaveLength(2)
})

it("shows no sum of requests and disables eviction order when the Pod list is cut off", () => {
  const table = { ...TABLE, truncated: true }
  render(element({ table }))
  expect(
    screen
      .getByRole("meter", { name: "Memory of n1" })
      .getAttribute("aria-valuetext"),
  ).toBe("Usage 1.0Gi (50%) · Allocatable 2.0Gi")
  // The limit sentence appears only once.
  expect(screen.getAllByText(/first 5,000 pods/)).toHaveLength(1)
  expect(screen.getByText("The total of requests is not shown.")).toBeTruthy()
  expect(eviction().disabled).toBe(true)
  expect(screen.getByText(/only some of the pods were read/)).toBeTruthy()
})

it("distinguishes loading, 0 items, and why it cannot be read", () => {
  const { rerender } = render(element({ table: null }))
  expect(screen.getByText("Loading pods…")).toBeTruthy()
  rerender(element({ table: { ...TABLE, rows: [] } }))
  expect(screen.getByText("No pods")).toBeTruthy()

  const onRetry = vi.fn()
  rerender(element({ table: null, error: "pods is forbidden", onRetry }))
  expect(screen.getByRole("alert").textContent).toBe(
    "Cannot list pods: pods is forbidden",
  )
  expect(screen.getAllByText(/pods is forbidden/)).toHaveLength(1)
  expect(screen.queryByText("No pods")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  expect(onRetry).toHaveBeenCalledTimes(1)
})
