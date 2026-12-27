import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { CompareWorkloadsTool } from "@/adapter/in/components/tools/CompareWorkloadsTool"
import type { WorkloadComparison } from "@/adapter/in/hooks/useWorkloadComparison"
import {
  COMPARED_KINDS,
  type ComparedWorkload,
  type WorkloadSide,
} from "@/domain/compare-workloads"

afterEach(cleanup)

const side = (image: string, replicas: number | null = 1): WorkloadSide => ({
  images: [{ container: "app", image }],
  replicas,
  object: {},
})
const workload = (
  name: string,
  change: Partial<ComparedWorkload>,
  kindName = "Deployment",
): ComparedWorkload => {
  const kind = COMPARED_KINDS.find(({ kind }) => kind === kindName)
  if (!kind) throw new Error(`no ${kindName}`)
  return {
    key: `${kindName}/${name}`,
    kind,
    name,
    left: side("app:1"),
    right: side("app:1"),
    state: "same",
    images: false,
    replicas: false,
    ...change,
  }
}
function show(
  rows: ComparedWorkload[],
  running: WorkloadComparison["running"] = {},
) {
  const onOpenRow = vi.fn()
  render(
    <CompareWorkloadsTool
      comparison={{
        tabs: [],
        ownName: "dev",
        rightId: null,
        onRight: vi.fn(),
        left: "shop",
        onLeftNamespace: vi.fn(),
        right: "shop",
        onRightNamespace: vi.fn(),
        blocked: null,
        comparing: false,
        onCompare: vi.fn(),
        result: {
          names: { left: "dev", right: "prod" },
          problems: [],
          notes: [],
          rows,
          readAt: 0,
        },
        differing: rows.filter(
          ({ key, state }) => state !== "same" || running[key],
        ),
        running,
        onOpenRow,
      }}
    />,
  )
  return { onOpenRow }
}
const rowOf = (name: string) => {
  const row = screen.getByText(name).closest("tr")
  if (!row) throw new Error(`no row for ${name}`)
  return row
}

it("shows text for each status that makes clear which side it is about", () => {
  show([
    workload("both", {
      state: "different",
      images: true,
      replicas: true,
      left: side("app:1", 2),
      right: side("app:2", 1),
    }),
    workload("here", { state: "only-left", right: null }),
    workload("there", { state: "only-right", left: null }),
    workload("unread-right", { state: "unknown", right: null }),
    workload("unread-left", { state: "unknown", left: null }),
    workload("equal", {}),
    workload(
      "agent",
      {
        state: "different",
        images: true,
        left: side("agent:1", null),
        right: side("agent:2", null),
      },
      "DaemonSet",
    ),
  ])
  expect(rowOf("Deployment/both").textContent).toContain("2 left, 1 right")
  expect(rowOf("Deployment/both").textContent).toContain("ImagesReplicas")
  expect(rowOf("Deployment/here").textContent).toContain("Only in dev")
  expect(rowOf("Deployment/here").textContent).toContain("1 left")
  expect(rowOf("Deployment/there").textContent).toContain("Only in prod")
  expect(rowOf("Deployment/there").textContent).toContain("1 right")
  expect(rowOf("Deployment/unread-right").textContent).toContain(
    "Cannot tell: not all Deployments in prod could be read",
  )
  expect(rowOf("Deployment/unread-left").textContent).toContain(
    "Cannot tell: not all Deployments in dev could be read",
  )
  // Do not write that the side that could not be read is absent.
  expect(rowOf("Deployment/unread-right").textContent).toContain(
    "Unknown1 left, unknown right",
  )
  expect(rowOf("Deployment/unread-left").textContent).toContain(
    "unknown left, 1 right",
  )
  expect(rowOf("DaemonSet/agent").textContent).toContain(
    "One per matching node",
  )
  screen.getByText(/^4 of 7 workloads differ\. 2 cannot be compared\. Read at/)

  // Identical rows are shown with Show all workloads.
  expect(screen.queryByText("Deployment/equal")).toBeNull()
  fireEvent.click(screen.getByRole("checkbox", { name: "Show all workloads" }))
  expect(rowOf("Deployment/equal").textContent).toContain("1 on both")
  expect(rowOf("Deployment/equal").textContent).toContain("None")
})

it("does not count as different when there are only undeterminable rows", () => {
  show([workload("web", { state: "unknown", right: null })])
  screen.getByText(/^0 of 1 workload differs\. 1 cannot be compared\./)
})

it("shows the running images per side when a row is opened, and marks different digests under the same tag", () => {
  const image = (digest: string) => ({
    images: [
      {
        container: "app",
        image: "app:1",
        digests: [digest],
        unreadable: false,
      },
    ],
    error: "",
  })
  const { onOpenRow } = show([workload("web", {})], {
    "Deployment/web": {
      state: "read",
      left: image("sha256:aaa"),
      right: image("sha256:bbb"),
      retagged: ["app"],
    },
  })
  expect(rowOf("Deployment/web").textContent).toContain(
    "Same tag, different digest",
  )
  fireEvent.click(within(rowOf("Deployment/web")).getAllByRole("button")[0])
  expect(onOpenRow).toHaveBeenCalledTimes(1)
  expect(
    screen.getByRole("heading", { name: "Running in dev" }).parentElement
      ?.textContent,
  ).toContain("sha256:aaa")
  expect(
    screen.getByRole("heading", { name: "Running in prod" }).parentElement
      ?.textContent,
  ).toContain("sha256:bbb")
  screen.getByText(/^Same tag, different digest: app\./)
})
