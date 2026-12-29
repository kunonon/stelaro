import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import type { ResourceTable } from "@/domain/resource"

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

afterEach(cleanup)

const NODE = {
  apiVersion: "v1",
  kind: "Node",
  metadata: { name: "nodes-1", uid: "node-1" },
  status: { allocatable: { cpu: "4", memory: "8Gi", pods: "10" } },
}
const POD = {
  metadata: { name: "web" },
  spec: {
    nodeName: "nodes-1",
    containers: [{ name: "app", resources: { requests: { cpu: "1" } } }],
  },
  status: { phase: "Running" },
}
const tableOf = (
  name: string,
  namespace: string | null,
  object: unknown,
): ResourceTable => ({
  columns: ["Namespace", "Name", "Ready", "Status", "Restarts", "Age"],
  rows: [
    {
      key: name,
      name,
      namespace,
      cells: [namespace ?? "", name, "1/1", "Running", "0", "1d"],
      object,
    },
  ],
  truncated: false,
})

function nodeApi() {
  const { api } = fakeApi()
  const read: string[] = []
  const { listResources, getResource } = api
  api.listResources = async (...args) => {
    const [, kind, fieldSelector] = args
    if (kind.kind === "Pod" && fieldSelector === "spec.nodeName=nodes-1") {
      read.push("pods of nodes-1")
      return tableOf("web", "shop", POD)
    }
    const table = await listResources(...args)
    return kind.kind === "Node"
      ? {
          ...table,
          rows: table.rows.map((row) => ({ ...row, namespace: null })),
        }
      : table
  }
  api.getResource = async (...args) =>
    args[1].kind.kind === "Node" ? NODE : getResource(...args)
  api.listApiResources = async () => []
  api.readObjects = async (_id, { kind }) => {
    read.push(kind)
    return {
      kind: "read",
      readAt: Date.now(),
      table:
        kind === "Pod"
          ? tableOf("web", "shop", POD)
          : kind === "Node"
            ? tableOf("nodes-1", null, NODE)
            : tableOf("nodes-1", null, { usage: { cpu: "2" } }),
    }
  }
  return { api, read }
}

it("the Node list shows allocation bars, and switching View to Allocation stops the reads for columns", async () => {
  const { api, read } = nodeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Nodes" }))
  const meter = await screen.findByRole("meter", { name: "CPU of nodes-1" })
  expect(meter.getAttribute("aria-valuetext")).toBe(
    "Usage 2 (50%) · Requested 1 (25%) · Allocatable 4",
  )
  expect([...read].sort()).toEqual(["Node", "NodeMetrics", "Pod"])

  fireEvent.click(screen.getByRole("button", { name: "View" }))
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "Allocation" }),
  )
  await screen.findByText(
    "3 of 4 CPU is free on 1 node. The most free on one node is 3.",
  )
  // The heading shows which view is being looked at.
  screen.getByRole("heading", { name: "Nodes · Allocation" })
  // Only what the view needs is read in addition.
  expect(read).toHaveLength(6)
})

it("moving from the Node Overview to the Pods tab lists the placed Pods, and a row opens the Pod", async () => {
  const { api, read } = nodeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Nodes" }))
  fireEvent.click(await screen.findByRole("cell", { name: "nodes-1" }))
  const pane = within(await screen.findByRole("dialog"))
  fireEvent.click(await pane.findByRole("button", { name: "Show pods" }))
  const table = within(
    await pane.findByRole("grid", { name: "Pods on this node" }),
  )
  expect(
    pane.getByRole("tab", { name: "Pods" }).getAttribute("aria-selected"),
  ).toBe("true")
  // In the Pods tab too, the detail pane does the only read.
  await waitFor(() => expect(read).toContain("pods of nodes-1"))
  fireEvent.click(table.getByText("web"))
  await pane.findByRole("button", { name: "Back to Node/nodes-1" })
})
