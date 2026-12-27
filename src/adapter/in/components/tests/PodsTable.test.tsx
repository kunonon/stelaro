import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import { PodsTable } from "@/adapter/in/components/PodsTable"
import { replicaTable } from "@/domain/ordinals"
import type { ResourceTable } from "@/domain/resource"
import { podUsageOf, workloadPods } from "@/domain/workload-pods"

afterEach(cleanup)

// API server table. Node is a column of kubectl get -o wide, so it goes into wideColumns.
const tableOf = (
  rows: [
    name: string,
    ready: string,
    status: string,
    restarts: string,
    age: string,
  ][],
): ResourceTable => ({
  columns: ["Namespace", "Name", "Ready", "Status", "Restarts", "Age"],
  wideColumns: ["IP", "Node"],
  rows: rows.map(([name, ...cells]) => ({
    key: name,
    name,
    namespace: "shop",
    cells: ["shop", name, ...cells],
    wideCells: ["10.0.0.1", "n1"],
  })),
  truncated: false,
})

const TABLE = tableOf([
  ["web-a", "1/1", "Running", "2 (5m ago)", "3d"],
  ["web-b", "0/1", "CrashLoopBackOff", "13 (1m ago)", "2h"],
  ["web-c", "1/1", "Running", "0", "10m"],
])

type Props = ComponentProps<typeof PodsTable>
// Output the passed table rows as is, as Pods of a kind whose owner cannot be verified.
const plainWorkload = (table: ResourceTable): Props["workload"] => ({
  ...workloadPods({}, table, null, { newest: null }),
  checking: false,
  unresolved: 0,
  marked: false,
  notes: [],
  usages: null,
  usageError: "",
})
const element = ({ table = TABLE, ...props }: Partial<Props> = {}) => (
  <PodsTable
    title="Pods matching the selector"
    table={table}
    workload={table && plainWorkload(table)}
    error=""
    onRetry={() => {}}
    onOpen={() => {}}
    {...props}
  />
)
const show = (props?: Partial<Props>) => render(element(props))

const headers = () =>
  screen.getAllByRole("columnheader").map((header) => header.textContent)
// Word added next to the heading. Not included in the heading name.
const heading = (name: string) =>
  document.getElementById(
    screen.getByRole("button", { name }).getAttribute("aria-describedby") ?? "",
  )?.textContent
const sortBy = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }))

it("colors rows by the same rule as the Pod list", () => {
  show()
  const tones = screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.getAttribute("data-tone"))
  // Failing Pods come first.
  expect(tones).toEqual(["danger", null, null])
})

it("opens the Pod when the row is pressed, or Enter or Space is pressed on it", () => {
  const onOpen = vi.fn()
  show({ onOpen })
  const row = screen.getByText("web-b").closest("tr")
  fireEvent.click(row as HTMLElement)
  fireEvent.keyDown(row as HTMLElement, { key: "Enter" })
  fireEvent.keyDown(row as HTMLElement, { key: "Enter", repeat: true })
  fireEvent.keyDown(row as HTMLElement, { key: " " })
  fireEvent.keyDown(row as HTMLElement, { key: " ", ctrlKey: true })
  expect(onOpen.mock.calls.map(([opened]) => opened.name)).toEqual([
    "web-b",
    "web-b",
    "web-b",
  ])
})

it("distinguishes loading, 0 items, why it cannot be read, and cut off at the limit", () => {
  const { rerender } = show({ table: null })
  expect(screen.getByText("Loading pods…")).toBeTruthy()
  expect(screen.queryByText("No pods")).toBeNull()

  rerender(element({ table: { ...TABLE, rows: [] } }))
  expect(screen.getByText("No pods")).toBeTruthy()

  // When it cannot be read, do not write 0.
  const onRetry = vi.fn()
  rerender(element({ table: null, error: "pods is forbidden", onRetry }))
  expect(screen.getByRole("alert").textContent).toBe(
    "Cannot list pods: pods is forbidden",
  )
  expect(screen.queryByText("No pods")).toBeNull()
  expect(screen.queryByText("Loading pods…")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  expect(onRetry).toHaveBeenCalledTimes(1)
  // Retry is removed by the re-read, so move focus to the heading.
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Pods matching the selector" }),
  )

  // On a failure after a successful read, keep the earlier table. Automatic re-reading continues,
  // so Retry is not shown.
  rerender(element({ error: "timed out" }))
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not refresh pods: timed out",
  )
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
  expect(podNames()).toHaveLength(3)

  rerender(element({ table: { ...TABLE, truncated: true } }))
  expect(
    screen.getByText(
      "Only the first 5,000 pods were read. Some pods are not shown.",
    ),
  ).toBeTruthy()
  expect(heading("Pods matching the selector")).toBe("3+")
})

it("keeps the count and the read failure in the heading even when the section is closed", () => {
  const closed = (props?: Partial<Props>) => (
    <SectionStateContext
      value={{ isOpen: () => false, setOpen: () => {}, keepOpen: () => {} }}
    >
      {element(props)}
    </SectionStateContext>
  )
  const { rerender } = render(
    closed({ table: null, error: "pods is forbidden" }),
  )
  const title = "Pods matching the selector"
  expect(screen.queryByRole("alert")).toBeNull()
  expect(heading(title)).toBe("Could not read")
  rerender(closed({ error: "timed out" }))
  expect(heading(title)).toBe("3Could not refresh")
  rerender(closed())
  expect(heading(title)).toBe("3")
})

// Child Pods. web-a is crashing on the new version, and web-b and web-c are running on the previous
// one.
const limits = { cpu: "100m", memory: "100Mi" }
const OWNER = {
  apiVersion: "apps/v1",
  kind: "DaemonSet",
  metadata: { uid: "ds-1" },
}
const podOf = (hash: string, node: string, status: object) => ({
  metadata: {
    labels: { "controller-revision-hash": hash },
    ownerReferences: [
      {
        apiVersion: "apps/v1",
        kind: "DaemonSet",
        controller: true,
        uid: "ds-1",
      },
    ],
  },
  spec: {
    nodeName: node,
    containers: [{ name: "app", image: "web:1", resources: { limits } }],
  },
  status,
})
const running = (minutes: number) => ({
  containerStatuses: [
    {
      name: "app",
      ready: true,
      state: {
        running: {
          startedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
        },
      },
    },
  ],
})
const OWNED: ResourceTable = {
  ...TABLE,
  rows: tableOf([
    ["web-c", "1/1", "Running", "0", "10m"],
    ["web-b", "1/1", "Running", "2 (5m ago)", "3d"],
    ["web-a", "0/1", "CrashLoopBackOff", "13 (1m ago)", "2h"],
  ]).rows.map((row, at) => ({
    ...row,
    object: [
      podOf("old", "n1", running(5)),
      podOf("old", "n2", running(60)),
      podOf("new", "n7", {
        containerStatuses: [
          {
            name: "app",
            ready: false,
            state: { waiting: { reason: "CrashLoopBackOff" } },
            lastState: {
              terminated: {
                reason: "OOMKilled",
                exitCode: 137,
                finishedAt: new Date(Date.now() - 300_000).toISOString(),
              },
            },
          },
        ],
      }),
    ][at],
  })),
}
const workloadOf = (
  usage: Record<string, string> | null,
  change: object = {},
): NonNullable<Props["workload"]> => {
  const { pods, others } = workloadPods(OWNER, OWNED, null, { newest: "new" })
  return {
    pods,
    others,
    checking: false,
    unresolved: 0,
    marked: true,
    notes: [],
    usageError: "",
    usages:
      usage &&
      new Map(
        pods.map(({ row }) => [
          row.key,
          podUsageOf(
            row.object,
            usage[row.name] && {
              containers: [
                { name: "app", usage: { cpu: "1m", memory: usage[row.name] } },
              ],
            },
          ),
        ]),
      ),
    ...change,
  }
}
const showWorkload = (workload: Props["workload"]) =>
  show({ title: "Pods of this DaemonSet", table: OWNED, workload })
const cellsOf = (name: string) =>
  [
    ...(screen
      .getByText(name, { selector: "td *" })
      .closest("tr")
      ?.querySelectorAll("td") ?? []),
  ].map((cell) =>
    [...cell.children].length > 0
      ? [...cell.children].map((line) => line.textContent)
      : cell.textContent,
  )
const podNames = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.querySelector("td div")?.textContent)

it("for a workload, shows 6 columns with failing Pods first: Node, new or old, last termination, usage, and length of the current run", () => {
  showWorkload(workloadOf({ "web-b": "90Mi", "web-c": "10Mi" }))
  expect(headers()).toEqual([
    "Name",
    "Status",
    "Ready",
    "Usage",
    "Running for",
    "Restarts",
  ])
  expect(heading("Pods of this DaemonSet")).toBe("3")
  expect(podNames()).toEqual(["web-a", "web-c", "web-b"])
  expect(cellsOf("web-a")).toEqual([
    ["web-a", "n7 · new"],
    ["CrashLoopBackOff", "OOMKilled (app), 5m ago"],
    "0/1",
    "—",
    "—",
    "13",
  ])
  expect(cellsOf("web-b")).toEqual([
    ["web-b", "n2 · old"],
    ["Running", ""],
    "1/1",
    ["90Mi", "app memory"],
    "60m",
    "2",
  ])
})

it("can sort by usage and current run length, always putting Pods without a value last", () => {
  showWorkload(workloadOf({ "web-b": "90Mi", "web-c": "10Mi" }))
  sortBy("Usage")
  expect(podNames()).toEqual(["web-c", "web-b", "web-a"])
  sortBy("Usage")
  expect(podNames()).toEqual(["web-b", "web-c", "web-a"])
  sortBy("Running for")
  expect(podNames()).toEqual(["web-c", "web-b", "web-a"])
  sortBy("Running for")
  expect(podNames()).toEqual(["web-b", "web-c", "web-a"])
})

it("drops the columns and shows the reason when usage cannot be read, counting excluded Pods and Pods of unknown owner", () => {
  showWorkload(
    workloadOf(null, {
      usageError: "no metrics",
      others: 2,
      checking: false,
      unresolved: 1,
      marked: false,
      notes: ["All 2 failing pods run on n7. No healthy pod does."],
    }),
  )
  expect(headers()).not.toContain("Usage")
  expect(cellsOf("web-a")[0]).toEqual(["web-a", "n7"])
  for (const line of [
    "All 2 failing pods run on n7. No healthy pod does.",
    "The controller of 1 pod could not be determined.",
    "2 more pods match the selector but are not controlled by this resource.",
    "Usage is not available: no metrics",
  ])
    expect(screen.getByText(line)).toBeTruthy()
})

// Rows per StatefulSet ordinal. DB Pods arrive in a list not in ordinal order.
const SET = {
  apiVersion: "apps/v1",
  kind: "StatefulSet",
  metadata: { name: "db", uid: "s1" },
  spec: {
    replicas: 3,
    volumeClaimTemplates: [{ metadata: { name: "data" } }],
  },
}
const showSet = (
  labels: Record<string, string>[],
  props: Partial<Props> = {},
  replicas: object = {},
) => {
  const base = tableOf(
    labels.map((_, at) => [`db-${at}`, "1/1", "Running", "0", "3d"]),
  )
  const rows = base.rows.map((row, at) => ({
    ...row,
    object: {
      metadata: {
        labels: { "controller-revision-hash": "db-a", ...labels[at] },
        ownerReferences: [
          {
            apiVersion: "apps/v1",
            kind: "StatefulSet",
            controller: true,
            uid: "s1",
          },
        ],
      },
      spec: { nodeName: "n1" },
      status: running(5),
    },
  }))
  const table = { ...base, rows: rows.reverse() }
  const members = workloadPods(SET, table, null, { newest: "db-a" })
  const claim = (name: string) => ({
    metadata: { name },
    status: { phase: "Bound", capacity: { storage: "1Gi" } },
  })
  const numbered = replicaTable(SET, members, {
    items: [claim("data-db-0"), claim("data-db-7")],
    error: "",
    truncated: false,
  })
  if (!numbered) throw new Error("no StatefulSet table")
  return show({
    title: "Pods of this StatefulSet",
    table,
    workload: {
      pods: members.pods,
      others: 0,
      checking: false,
      unresolved: 0,
      marked: false,
      notes: [],
      usages: null,
      usageError: "",
    },
    replicas: {
      ...numbered,
      namespace: "shop",
      revisions: new Map([["db-a", "4"]]),
      notes: [],
      claimsRead: true,
      claimsTruncated: false,
      claimsError: "",
      refresh: () => {},
      ...replicas,
    },
    ...props,
  })
}

it("for a StatefulSet, also shows ordinals without Pods and PVCs in ordinal order, separating PVCs outside the range", () => {
  const onOpen = vi.fn()
  showSet([{}, {}], { onOpen, openRelated: () => () => {} })
  expect(headers().slice(0, 7)).toEqual([
    "Name",
    "Status",
    "Ready",
    "Usage",
    "Running for",
    "Restarts",
    "Claims",
  ])
  expect(podNames().slice(0, 3)).toEqual(["0 · db-0", "1 · db-1", "2 · db-2"])
  expect(cellsOf("0 · db-0")).toEqual([
    ["0 · db-0", "n1 · revision 4"],
    ["Running", ""],
    "1/1",
    "",
    "5m",
    "0",
    ["data-db-0", "Bound 1Gi"],
  ])
  expect(cellsOf("2 · db-2")).toEqual([
    ["2 · db-2", ""],
    ["Missing", ""],
    "—",
    "—",
    "—",
    "—",
    ["data-db-2", "Missing"],
  ])
  // Only existing Pods are counted.
  expect(heading("Pods of this StatefulSet")).toBe("2")
  // A row without a Pod does not open.
  fireEvent.click(screen.getByText("2 · db-2"))
  expect(onOpen).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText("1 · db-1"))
  expect(onOpen).toHaveBeenCalledTimes(1)
  expect(screen.getByText("Current replicas: db-0 to db-2.")).toBeTruthy()
  expect(
    screen.getByRole("button", {
      name: "Open PersistentVolumeClaim/data-db-7",
    }),
  ).toBeTruthy()
  // Sorting is by ordinal, not by characters.
  sortBy("Name")
  sortBy("Name")
  expect(podNames()[0]).toBe("2 · db-2")
})

it("adds a column only when there are labels with differing values, staying within 7 columns even with a PVC column", () => {
  showSet([{ role: "primary" }, { role: "replica" }])
  expect(headers().slice(0, 7)).toEqual([
    "Name",
    "Status",
    "Ready",
    "Usage",
    "Restarts",
    "Claims",
    "Labels",
  ])
  const cells = cellsOf("0 · db-0")
  expect(cells[4]).toEqual(["0", "running 5m"])
  expect(cells[6]).toBe("role=primary")
  expect(cellsOf("2 · db-2")[6]).toBe("—")
})

it("shows the reason instead of the column when PVCs cannot be read", () => {
  showSet([{}], {}, { claimsRead: false, claimsError: "forbidden" })
  expect(headers()).not.toContain("Claims")
  expect(
    screen.getByText("Volume claims are not shown: forbidden"),
  ).toBeTruthy()
})

it("moves focus to the first remaining button when the pressed action's button disappears", () => {
  const actions = (...labels: string[]) =>
    labels.map((label) => (
      <button key={label} type="button">
        {label}
      </button>
    ))
  const { rerender } = render(element({ actions: actions("Hold", "Release") }))
  screen.getByRole("button", { name: "Release" }).focus()
  rerender(element({ actions: actions("Hold") }))
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Hold" }),
  )
})

it("shows the digest under the name, without adding a column, only when the same image has different digests across Pods", () => {
  show()
  const columns = headers()
  cleanup()
  const workload = plainWorkload(TABLE)
  const withIds = (ids: string[]): Props["workload"] =>
    workload && {
      ...workload,
      pods: workload.pods.map((pod, at) => ({
        ...pod,
        owned: true,
        images: [
          { image: "web:1", imageId: `web@sha256:${ids[at].repeat(64)}` },
        ],
      })),
    }
  show({ workload: withIds(["a", "a", "a"]) })
  expect(screen.queryByText(/sha256/)).toBeNull()
  cleanup()
  show({ workload: withIds(["a", "b", "b"]) })
  expect(headers()).toEqual(columns)
  expect(screen.getAllByText(/sha256:bbbbbbbbbbbb…/)).toHaveLength(2)
  expect(screen.getAllByText(/sha256:aaaaaaaaaaaa…/)).toHaveLength(1)
})
