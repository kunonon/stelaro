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
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const button = (name: string) => screen.getByRole("button", { name })
const expanded = (name: string) => button(name).getAttribute("aria-expanded")

it("section open state remains when another resource is opened in the same tab", async () => {
  await openCluster(fakeApi().api)
  await openPod()
  expect(expanded("Containers")).toBe("true")
  fireEvent.click(button("Containers"))
  fireEvent.click(button("Close"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  fireEvent.click(button("Deployments"))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  await screen.findByRole("button", { name: "Containers" })
  expect(expanded("Containers")).toBe("false")
  expect(expanded("Details")).toBe("true")
})

it("does not read usage while Resources is closed, and reads it when opened", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { api } = fakeApi()
    const usage = vi.spyOn(api, "podResourceUsage")
    await openCluster(api)
    await openPod()
    expect(usage).toHaveBeenCalled()
    fireEvent.click(button("Resources"))
    usage.mockClear()
    await act(() => vi.advanceTimersByTimeAsync(USAGE_REFRESH_MS * 3))
    expect(usage).not.toHaveBeenCalled()
    fireEvent.click(button("Resources"))
    await waitFor(() => expect(usage).toHaveBeenCalledTimes(1))
  } finally {
    cleanup()
    await vi.runOnlyPendingTimersAsync()
    vi.useRealTimers()
  }
})

it("ReplicaSet details have a table of its Pods and a Logs tab", async () => {
  const { api } = fakeApi()
  const getResource = api.getResource
  api.getResource = async (connectionId, target) => {
    const object = (await getResource(connectionId, target)) as object
    return target.kind.kind === "ReplicaSet"
      ? {
          ...object,
          spec: {
            selector: { matchLabels: { app: "web" } },
            template: { spec: { containers: [{ name: "app" }] } },
          },
        }
      : object
  }
  await openCluster(api)
  fireEvent.click(button("ReplicaSets"))
  fireEvent.click(await screen.findByRole("cell", { name: "replicasets-1" }))
  expect(
    await screen.findByRole("grid", { name: "Pods of this ReplicaSet" }),
  ).toBeTruthy()
  expect(screen.getByRole("tab", { name: "Logs" })).toBeTruthy()
})

it("the Deployment overview lists why Pods cannot be created, Rollout and Pods; Stalled leads to the reason", async () => {
  const { api } = fakeApi()
  const getResource = api.getResource
  api.getResource = async (connectionId, target) => {
    const object = (await getResource(connectionId, target)) as {
      metadata: object
    }
    return target.kind.kind === "Deployment"
      ? {
          ...object,
          apiVersion: "apps/v1",
          kind: "Deployment",
          metadata: { ...object.metadata, uid: "d-1" },
          spec: {
            replicas: 3,
            selector: { matchLabels: { app: "web" } },
            template: { spec: { containers: [{ name: "app" }] } },
          },
          status: {
            conditions: [
              {
                type: "ReplicaFailure",
                status: "True",
                message: "exceeded quota: few",
              },
            ],
          },
        }
      : object
  }
  await openCluster(api)
  fireEvent.click(button("Deployments"))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  const why = await screen.findByRole("button", {
    name: "Why this Deployment is not ready",
  })
  // The same text also appears in the Conditions table, which is a record.
  const messages = () => screen.queryAllByText("exceeded quota: few").length
  expect(messages()).toBe(2)
  expect(screen.queryByText("Replicas")).toBeNull()
  fireEvent.click(why)
  expect(messages()).toBe(1)
  fireEvent.click(button("Stalled, see above"))
  expect(messages()).toBe(2)
  expect(document.activeElement).toBe(why)
  const order = screen
    .getAllByRole("button", { expanded: true })
    .map((section) => section.textContent)
  expect(order.slice(0, 3)).toEqual([
    "Why this Deployment is not ready",
    "Rollout",
    expect.stringMatching(/^Pods/),
  ])
})

it("the heading makes full names and namespaces that do not fit readable via title", async () => {
  await openCluster(fakeApi().api)
  await openPod()
  expect(screen.getByTitle("pods-1").tagName).toBe("H2")
  expect(screen.getByTitle("Pod in kube-system")).toBeTruthy()
})

it("can open the target Pods from the Service Overview", async () => {
  const { api } = fakeApi()
  const getResource = api.getResource
  api.getResource = async (connectionId, target) => {
    const object = (await getResource(connectionId, target)) as object
    return target.kind.kind === "Service"
      ? {
          ...object,
          spec: { selector: { app: "web" }, ports: [{ port: 80 }] },
        }
      : object
  }
  api.readObjects = async (_connectionId, kind) => ({
    kind: "read",
    readAt: 1,
    table: {
      columns: ["Name", "Ready", "Status"],
      truncated: false,
      rows:
        kind.kind === "Pod"
          ? [
              {
                key: "web-1",
                name: "web-1",
                namespace: "default",
                cells: ["web-1", "1/1", "Running"],
                object: {
                  metadata: { uid: "p1" },
                  status: { phase: "Running" },
                },
              },
            ]
          : [],
    },
  })
  await openCluster(api)
  fireEvent.click(button("Services"))
  fireEvent.click(await screen.findByRole("cell", { name: "services-1" }))
  await screen.findByRole("region", { name: "Ports" })
  // A cluster with only fixed kinds has no EndpointSlice kind found, so do not guess.
  await screen.findByText("Unknown")
  // Can open from both Backends and Selected workloads.
  fireEvent.click(screen.getAllByRole("button", { name: "Open Pod/web-1" })[0])
  await waitFor(() =>
    expect(
      screen.getByRole("dialog").querySelector("h2")?.textContent,
    ).toContain("web-1"),
  )
})
