import { cleanup, fireEvent, screen, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import type { ResourceTable } from "@/domain/resource"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
afterEach(cleanup)

const podRow = (name: string, exitCode: number, index: string) => ({
  key: `${name}-uid`,
  name,
  namespace: "kube-system",
  cells: [name, "0/1", exitCode === 0 ? "Completed" : "Error", "0"],
  object: {
    metadata: {
      annotations: { "batch.kubernetes.io/job-completion-index": index },
      ownerReferences: [{ kind: "Job", uid: "uid-of-body", controller: true }],
    },
    spec: { nodeName: "n1", containers: [{ name: "app" }] },
    status: {
      phase: exitCode === 0 ? "Succeeded" : "Failed",
      containerStatuses: [
        {
          name: "app",
          restartCount: 0,
          state: {
            terminated: {
              exitCode,
              reason: exitCode === 0 ? "Completed" : "Error",
              finishedAt: "2026-12-23T10:00:00Z",
            },
          },
        },
      ],
    },
  },
})

const pods: ResourceTable = {
  columns: ["Name", "Ready", "Status", "Restarts"],
  truncated: false,
  rows: [podRow("load-ok", 0, "0"), podRow("load-bad", 3, "1")],
}

function jobCluster() {
  const fake = fakeApi()
  const baseList = fake.api.listResources
  fake.api.listResources = async (connectionId, kind, field, label, ...rest) =>
    kind.kind === "Pod" && label
      ? pods
      : baseList(connectionId, kind, field, label, ...rest)
  const baseGet = fake.api.getResource
  fake.api.getResource = async (connectionId, target) => {
    const body = (await baseGet(connectionId, target)) as {
      metadata: Record<string, unknown>
    }
    return target.kind.kind === "Job"
      ? {
          ...body,
          spec: {
            completionMode: "Indexed",
            backoffLimit: 4,
            selector: { matchLabels: { "job-name": target.name } },
            template: {
              spec: { restartPolicy: "Never", containers: [{ name: "app" }] },
            },
          },
          status: {
            failed: 1,
            succeeded: 1,
            completedIndexes: "0",
            conditions: [
              {
                type: "Failed",
                status: "True",
                lastTransitionTime: "2026-12-23T10:00:00Z",
              },
            ],
          },
        }
      : body
  }
  return fake
}

it("opening a Job shows Attempts instead of the Pod table, and a row's Logs opens that Pod's logs", async () => {
  const fake = jobCluster()
  await openCluster(fake.api)
  fireEvent.click(screen.getByRole("button", { name: "Jobs" }))
  fireEvent.click(await screen.findByRole("cell", { name: "jobs-1" }))

  await screen.findByRole("button", { name: "Logs of load-bad" })
  expect(screen.getByRole("button", { name: "Attempts" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Pods" })).toBeNull()
  expect(screen.getByText("1 of 4 retries used")).toBeTruthy()
  expect(screen.getByText(/^exit code 3, Error \(app\) at /)).toBeTruthy()
  expect(screen.getByText("Cleanup")).toBeTruthy()
  expect(screen.getByText("Not deleted automatically")).toBeTruthy()

  fireEvent.click(screen.getByRole("checkbox", { name: "Failed indexes only" }))
  expect(screen.queryByRole("button", { name: "Logs of load-ok" })).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Logs of load-bad" }))
  const pod = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "Pod",
  })
  expect(pod.selectedOptions[0].textContent).toContain("load-bad")
})

it("the CronJob Runs tab lists the remaining Jobs and goes from name to Job detail", async () => {
  const fake = jobCluster()
  fake.api.readObjects = async (_connectionId, kind) => ({
    kind: "read",
    readAt: 0,
    table: {
      columns: [],
      truncated: false,
      rows:
        kind.kind === "Job"
          ? [
              {
                key: "run-uid",
                name: "cronjobs-1-123",
                namespace: "kube-system",
                cells: [],
                object: {
                  metadata: {
                    uid: "run-uid",
                    ownerReferences: [{ uid: "uid-of-body", controller: true }],
                  },
                  status: { startTime: "2026-12-23T10:00:00Z", active: 1 },
                },
              },
            ]
          : [],
    },
  })
  await openCluster(fake.api)
  fireEvent.click(screen.getByRole("button", { name: "CronJobs" }))
  fireEvent.click(await screen.findByRole("cell", { name: "cronjobs-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Runs" }))

  const table = await screen.findByRole("region", { name: "Runs" })
  expect(within(table).getByText("Running")).toBeTruthy()
  expect(
    screen.getByText(
      "Keeps the last 3 successful runs and 1 failed run. Older runs are not in the cluster.",
    ),
  ).toBeTruthy()
  fireEvent.click(within(table).getByText("Running"))
  expect(
    await screen.findByRole("heading", { name: /cronjobs-1-123/ }),
  ).toBeTruthy()
})
