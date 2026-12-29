import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import type { ResourceKind } from "@/domain/resource"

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

const kindOf = (
  group: string,
  version: string,
  kind: string,
  plural: string,
): ResourceKind => ({
  group,
  version,
  plural,
  kind,
  namespaced: true,
  label: kind,
})
const QUOTA_KIND = kindOf("", "v1", "ResourceQuota", "resourcequotas")
const HPA_KIND = kindOf(
  "autoscaling",
  "v2",
  "HorizontalPodAutoscaler",
  "horizontalpodautoscalers",
)

const QUOTA = {
  apiVersion: "v1",
  kind: "ResourceQuota",
  metadata: { name: "team-quota", namespace: "shop", uid: "q1" },
  spec: { scopes: ["NotTerminating"] },
  status: {
    hard: { pods: "10", "requests.cpu": "8" },
    used: { pods: "3", "requests.cpu": "7600m" },
  },
}
const HPA = {
  apiVersion: "autoscaling/v2",
  kind: "HorizontalPodAutoscaler",
  metadata: { name: "web", namespace: "shop", uid: "h1" },
  spec: {
    minReplicas: 2,
    maxReplicas: 5,
    scaleTargetRef: { apiVersion: "apps/v1", kind: "Deployment", name: "web" },
    metrics: [
      {
        type: "Resource",
        resource: {
          name: "cpu",
          target: { type: "Utilization", averageUtilization: 60 },
        },
      },
    ],
  },
  status: {
    currentReplicas: 5,
    desiredReplicas: 5,
    currentMetrics: [{ type: "" }],
    conditions: [
      {
        type: "ScalingLimited",
        status: "True",
        reason: "TooManyReplicas",
        message: "the desired replica count is more than the maximum",
      },
    ],
  },
}

function quotaApi() {
  const { api } = fakeApi()
  const { listResources, getResource } = api
  const objects: Record<string, { metadata: { name: string } }> = {
    ResourceQuota: QUOTA,
    HorizontalPodAutoscaler: HPA,
  }
  const reads: string[] = []
  api.listNamespaces = async () => ({
    kind: "listed",
    names: ["default", "shop"],
    truncated: false,
  })
  const { listKinds } = api
  api.listKinds = async (id) => {
    const found = await listKinds(id)
    return {
      ...found,
      kinds: [
        ...found.kinds,
        ...[QUOTA_KIND, HPA_KIND].map((kind) => ({ ...kind, shortNames: [] })),
      ],
    }
  }
  const tableOf = (kind: string) => ({
    columns: ["Namespace", "Name", "Age"],
    rows: [
      {
        key: `${kind}-1`,
        name: objects[kind].metadata.name,
        namespace: "shop",
        cells: ["shop", objects[kind].metadata.name, "1d"],
        object: objects[kind],
      },
    ],
    truncated: false,
  })
  api.listResources = async (...args) =>
    args[1].kind in objects ? tableOf(args[1].kind) : listResources(...args)
  api.getResource = async (...args) =>
    objects[args[1].kind.kind] ?? getResource(...args)
  api.readObjects = async (_id, { kind }, { namespace }) => {
    reads.push(`${kind} ${namespace}`)
    return kind === "ResourceQuota"
      ? { kind: "read", readAt: Date.now(), table: tableOf(kind) }
      : { kind: "refused", code: 403, error: "forbidden", retryable: false }
  }
  return { api, reads }
}

const search = (value: string) => {
  const box = screen.getByRole("combobox", { name: "Search resources" })
  // Names of namespaces to narrow to are read when entering the search box.
  fireEvent.focus(box)
  fireEvent.change(box, { target: { value } })
}
const section = (name: string) =>
  screen
    .getByRole("button", { name })
    .closest<HTMLElement>("section") as HTMLElement

it("above a list narrowed to one namespace, reports a nearly full quota and opens its details", async () => {
  const { api, reads } = quotaApi()
  await openCluster(api)
  expect(screen.queryByText(/^Quota team-quota/)).toBeNull()
  expect(reads).not.toContain("ResourceQuota shop")

  search("kind=Service namespace=shop ")
  await screen.findByText(
    "Quota team-quota: requests.cpu is 95% used (7.6 of 8)",
  )
  fireEvent.click(screen.getByRole("button", { name: "Open quota" }))
  await screen.findByRole("button", { name: "Used" })
  const used = section("Used")
  expect(
    within(used).getByText("Counts only what matches: NotTerminating"),
  ).toBeTruthy()
  expect(
    within(used)
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole("cell")
          .map((c) => c.textContent),
      ),
  ).toEqual([
    ["requests.cpu", "95%", "7.6", "8", "400m"],
    ["pods", "30%", "3", "10", "7"],
  ])
})

it("the ResourceQuota list shows a Used column for the fullest item, without repeating it in the notice line", async () => {
  const { api } = quotaApi()
  await openCluster(api)
  search("kind=ResourceQuota namespace=shop ")
  const meter = await screen.findByRole("meter", { name: "requests.cpu" })
  expect(meter.getAttribute("aria-valuetext")).toBe("95% used (7.6 of 8)")
  expect(meter.closest("td")?.textContent).toBe("requests.cpu 95%")
  expect(screen.queryByText(/^Quota team-quota/)).toBeNull()
})

it("the HPA list and all-kinds search add a text reason to maxed rows; details show range, metrics and reason", async () => {
  const { api } = quotaApi()
  await openCluster(api)
  search("kind=HorizontalPodAutoscaler ")
  const note = await screen.findByText("At maxReplicas")
  expect(note.closest("tr")?.getAttribute("data-tone")).toBe("starting")

  // Search results have no added columns, so only the text after the name explains the color.
  search("web ")
  const found = await screen.findByRole("grid", {
    name: "HorizontalPodAutoscaler",
  })
  expect(within(found).getByText("At maxReplicas")).toBeTruthy()

  fireEvent.click(within(found).getByText("At maxReplicas"))
  await screen.findByRole("button", { name: "Autoscaling" })
  const autoscaling = section("Autoscaling")
  for (const text of [
    "At maxReplicas",
    "the desired replica count is more than the maximum",
    "min 2, max 5",
    "current 5, desired 5",
    "Unknown",
    "60% of requests",
  ])
    expect(within(autoscaling).getByText(text)).toBeTruthy()
  const room = section("Room to grow")
  await waitFor(() =>
    expect(room.textContent).toContain(
      "Already at maxReplicas (5). Can't tell how many pods fit the quota. Could not read the target: ",
    ),
  )
  expect(room.textContent).toContain("Node capacity is not checked.")
})
