import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { AllocationView } from "@/adapter/in/components/list-views/AllocationView"
import { AllocationSection } from "@/adapter/in/components/overview/AllocationSection"
import { DaemonNodesSection } from "@/adapter/in/components/overview/DaemonNodesSection"
import { NodeComparisonSection } from "@/adapter/in/components/overview/NodeComparisonSection"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import { nodeAllocation, type PodHold } from "@/domain/allocation"
import type { ResourceRow } from "@/domain/resource"

afterEach(cleanup)

const GPU = "nvidia.com/gpu"
const hold = (
  name: string,
  amounts: Record<string, number>,
  daemonSet = false,
): PodHold => ({
  row: { key: name, name, namespace: "ml", cells: [] } as ResourceRow,
  node: "",
  daemonSet,
  amounts: new Map(Object.entries({ ...amounts, pods: 1 })),
})
const node = (name: string, holds: PodHold[] | null, spec = {}, gpus = 0) =>
  nodeAllocation(
    {
      metadata: { name },
      spec,
      status: {
        allocatable: { cpu: "4", memory: "8Gi", pods: "10", [GPU]: `${gpus}` },
        capacity: { cpu: "4", memory: "8Gi", pods: "10", [GPU]: "8" },
      },
    },
    holds,
  )
const rowsOf = (label: string) =>
  [
    ...(screen
      .getByRole("region", { name: label })
      .querySelectorAll("tbody tr") ?? []),
  ].map((row) => [...row.querySelectorAll("td")].map((c) => c.textContent))
const headers = () =>
  screen.getAllByRole("columnheader").map((header) => header.textContent)

type ViewProps = ComponentProps<typeof AllocationView>
const view = (props: Partial<ViewProps>) => (
  <AllocationView
    aboutUsage={() => ({ label: "Why?", onSelect: () => {} })}
    label="Allocation"
    nodes={null}
    total={0}
    truncated={false}
    resources={["cpu", "memory", GPU]}
    hasClaims={false}
    usages={new Map()}
    heldNote=""
    usageError=""
    error=""
    readAt={null}
    refresh={() => {}}
    openRelated={() => () => {}}
    {...props}
  />
)

it("Allocation shows total free and the largest on one Node in the heading, and separates cordoned Nodes", () => {
  render(
    view({
      total: 3,
      nodes: [
        node("n1", [hold("a", { cpu: 1000 })]),
        node("n2", [hold("b", { cpu: 3500 })]),
        node("n3", [], { unschedulable: true }),
      ],
    }),
  )
  expect(
    screen.getByText(
      "3.5 of 8 CPU is free on 2 nodes. The most free on one node is 3.",
    ),
  ).toBeTruthy()
  expect(rowsOf("Allocation").map(([name]) => name)).toEqual(["n1", "n2"])
  expect(rowsOf("Cordoned nodes").map(([name]) => name)).toEqual(["n3"])
})

it("chooses an extended resource, opens a row, and lists the holding Pods in descending order, which can be opened", () => {
  const opened = vi.fn()
  render(
    view({
      total: 2,
      hasClaims: true,
      nodes: [
        node(
          "n1",
          [
            hold("small", { [GPU]: 1 }),
            hold("none", { cpu: 100 }),
            hold("large", { [GPU]: 4 }, true),
          ],
          {},
          7,
        ),
      ],
      openRelated:
        ({ name }) =>
        () =>
          opened(name),
    }),
  )
  fireEvent.change(screen.getByLabelText("Resource"), {
    target: { value: GPU },
  })
  // allocatable is reduced only by the number of failed devices.
  expect(screen.getByText("7 of 8 allocatable")).toBeTruthy()
  expect(screen.getByText(/\(DRA\) are not counted/)).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "n1", expanded: false }))
  expect(
    screen.getAllByRole("listitem").map((item) => item.textContent),
  ).toEqual(["4 pod/large in ml (DaemonSet)", "1 pod/small in ml"])
  fireEvent.click(screen.getByText("pod/large"))
  expect(opened).toHaveBeenCalledWith("large")
})

it("shows neither allocated and free columns nor headings when not all Pods could be read, only the reason and allocatable", () => {
  render(view({ total: 1, nodes: [node("n1", null)], heldNote: "Too many" }))
  expect(headers()).toEqual(["Node", "Allocation", "Allocatable", "Taints"])
  expect(screen.getByText("Too many")).toBeTruthy()
  expect(screen.queryByText(/^Free /)).toBeNull()
})

type SectionProps = ComponentProps<typeof AllocationSection>
const section = (props: Partial<SectionProps> = {}) => (
  <AllocationSection
    allocation={node("n1", [
      hold("a", { cpu: 1000 }),
      hold("b", { cpu: 500 }, true),
    ])}
    usage={new Map([["cpu", 250]])}
    usageError=""
    podUsages={null}
    podUsageError=""
    truncated={false}
    podsError=""
    showPods={() => {}}
    refresh={() => {}}
    {...props}
  />
)

it("Node Allocation lists requests, DaemonSet share, usage, and free, and can move to the Pods tab", () => {
  const showPods = vi.fn()
  render(section({ showPods }))
  expect(rowsOf("Allocation")[0]).toEqual([
    "CPU",
    "req 38% · used 6%",
    "1.5",
    "500m",
    "250m",
    "4",
    "2.5",
  ])
  fireEvent.click(screen.getByRole("button", { name: "Show pods" }))
  expect(showPods).toHaveBeenCalled()
})

it("Node Allocation omits columns determined by requests and shows the reason on one line when Pods cannot be read", () => {
  render(section({ allocation: node("n1", null), podsError: "forbidden" }))
  expect(headers()).toEqual(["Resource", "Allocation", "Usage", "Allocatable"])
  expect(
    screen.getByText(
      "Requests and free amounts are not shown, because pods could not be read: forbidden",
    ),
  ).toBeTruthy()
})

it("Node Allocation shows the reason with the earlier values and keeps a mark in the heading when Pods cannot be re-read", () => {
  render(section({ podsError: "etcd timeout" }))
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not refresh pods: etcd timeout",
  )
  expect(screen.getByText("Could not refresh")).toBeTruthy()
  expect(headers()).toContain("Requested")
})

it("Allocation states that DRA devices are not counted even without extended resources", () => {
  const props = { nodes: [node("n1", [])], resources: ["cpu", "memory"] }
  const dra = "Devices allocated through resource claims (DRA) are not counted."
  const { rerender } = render(view(props))
  expect(screen.queryByText(dra)).toBeNull()
  rerender(view({ ...props, hasClaims: true }))
  expect(screen.getByText(dra)).toBeTruthy()
})

it("Allocation omits Nodes without the chosen extended resource and states the number of Nodes", () => {
  const bare = (name: string) =>
    nodeAllocation(
      { metadata: { name }, status: { allocatable: { cpu: "4" } } },
      [],
    )
  render(
    view({ nodes: [node("n1", [], {}, 8), bare("n2"), bare("n3")], total: 3 }),
  )
  fireEvent.change(screen.getByLabelText("Resource"), {
    target: { value: GPU },
  })
  expect(rowsOf("Allocation").map(([name]) => name)).toEqual(["n1"])
  expect(
    screen.getByText(`2 nodes do not have ${GPU} and are not listed.`),
  ).toBeTruthy()
})

type CompareProps = ComponentProps<typeof NodeComparisonSection>
const comparison = (props: Partial<CompareProps> = {}) => (
  <NodeComparisonSection
    nodes={null}
    gated=""
    notEvaluated={["volumes"]}
    truncated={false}
    heldNote=""
    error=""
    reading={false}
    readAt={null}
    compare={() => {}}
    refresh={undefined}
    openRelated={() => null}
    {...props}
  />
)

it("Compare with nodes shows no result until pressed, and does not write that it will fit", () => {
  const compare = vi.fn()
  const { rerender } = render(comparison({ compare }))
  fireEvent.click(screen.getByRole("button", { name: "Compare" }))
  expect(compare).toHaveBeenCalledTimes(1)
  rerender(
    comparison({
      nodes: [
        { name: "n1", unmet: [], unknown: [] },
        { name: "n2", unmet: ["CPU: needs 8, free 2"], unknown: ["Odd"] },
      ],
    }),
  )
  expect(rowsOf("Compare with nodes")).toEqual([
    ["n1", "No unmet condition found"],
    ["n2", "CPU: needs 8, free 2Odd"],
  ])
  expect(screen.getByText(/Not evaluated: volumes\./).textContent).toContain(
    "may still not accept this pod",
  )
})

it("Compare with nodes shows the sentence when there is a scheduling gate", () => {
  render(comparison({ gated: "Held by a gate" }))
  expect(screen.getByText("Held by a gate")).toBeTruthy()
})

it("DaemonSet Nodes shows counts and reasons per state, without an error color for those not targeted", () => {
  render(
    <SectionStateContext
      value={{ isOpen: () => true, setOpen: () => {}, keepOpen: () => {} }}
    >
      <DaemonNodesSection
        nodes={[
          { name: "n1", state: "noPod", pod: null, reasons: [] },
          {
            name: "n2",
            state: "notTargeted",
            pod: null,
            reasons: ["Taint gpu:NoSchedule is not tolerated"],
          },
        ]}
        podsUnread={false}
        truncatedPods={false}
        truncated={false}
        readAt={null}
        error=""
        podsError="etcd timeout"
        refresh={() => {}}
        openRelated={() => null}
      />
    </SectionStateContext>,
  )
  expect(screen.getByText("1 no pod, 1 not targeted")).toBeTruthy()
  expect(rowsOf("Nodes")[1]).toEqual([
    "n2",
    "Not targeted",
    "",
    "Taint gpu:NoSchedule is not tolerated",
  ])
  // No color or mark; write only the status text.
  const cell = screen.getByText("Not targeted")
  expect(cell.tagName).toBe("TD")
  expect(cell.children).toHaveLength(0)
  expect(cell.className).not.toMatch(/destructive|warning/)
  expect(screen.getByText("Could not refresh pods: etcd timeout")).toBeTruthy()
})
