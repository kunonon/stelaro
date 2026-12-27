import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import type { ObjectChange } from "@/domain/change"
import type { ResourceTable } from "@/domain/resource"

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

const SET = "statefulsets-1"
const ordinals = [0, 1, 2]

// Opens a StatefulSet with 3 replicas. partition changes with the sent changes.
async function openSet(options?: { writable: boolean }) {
  const fake = fakeApi()
  const state = { partition: 0 }
  const baseGet = fake.api.getResource
  const body = async (...args: Parameters<typeof baseGet>) => {
    const object = (await baseGet(...args)) as { metadata: object }
    return {
      ...object,
      apiVersion: "apps/v1",
      kind: "StatefulSet",
      metadata: { ...object.metadata, name: SET, generation: 1 },
      spec: {
        replicas: 3,
        selector: { matchLabels: { app: "db" } },
        template: { spec: { containers: [{ name: "app", image: "db:1" }] } },
        updateStrategy: {
          type: "RollingUpdate",
          rollingUpdate: { partition: state.partition },
        },
      },
      status: {
        observedGeneration: 1,
        replicas: 3,
        readyReplicas: 3,
        availableReplicas: 3,
        currentRevision: "old",
        updateRevision: "new",
      },
    }
  }
  const pods: ResourceTable = {
    columns: ["Namespace", "Name", "Ready", "Status", "Restarts", "Age"],
    truncated: false,
    rows: ordinals.map((at) => ({
      key: `pod-${at}`,
      name: `${SET}-${at}`,
      namespace: "default",
      cells: ["default", `${SET}-${at}`, "1/1", "Running", "0", "3d"],
      object: {
        metadata: {
          labels: { "controller-revision-hash": "old" },
          ownerReferences: [
            {
              apiVersion: "apps/v1",
              kind: "StatefulSet",
              controller: true,
              uid: "uid-of-body",
            },
          ],
        },
        status: { conditions: [{ type: "Ready", status: "True" }] },
      },
    })),
  }
  const sent: ObjectChange[] = []
  const baseList = fake.api.listResources
  fake.api.getResource = body
  fake.api.listResources = async (...args) =>
    args[1].kind === "Pod" && args[3] ? pods : baseList(...args)
  fake.api.readObject = async (connectionId, target) => ({
    kind: "read",
    readAt: 1,
    object: await body(connectionId, target),
  })
  fake.api.readObjects = async (_connectionId, kind) => ({
    kind: "read",
    readAt: 1,
    table: kind.kind === "Pod" ? pods : { ...pods, rows: [] },
  })
  fake.api.changeObject = async (_connectionId, _target, change) => {
    sent.push(change)
    const [operation] = change.patch.body as { value: { partition: number } }[]
    state.partition = operation.value.partition
    return { kind: "done", object: null, warnings: [] }
  }
  await openCluster(fake.api, undefined, undefined, options)
  fireEvent.click(screen.getByRole("button", { name: "StatefulSets" }))
  fireEvent.click(await screen.findByRole("cell", { name: SET }))
  await screen.findByRole("button", { name: "Hold updates" })
  return { sent }
}
const button = (name: string) => screen.getByRole("button", { name })

it("holds updates above the ordinal table and advances only the named one", async () => {
  const { sent } = await openSet()
  // The operation is inside the section and not in the heading's action list.
  const section = button("Hold updates").closest('[data-section="pods"]')
  expect(within(section as HTMLElement).getByText(`0 · ${SET}-0`)).toBeTruthy()

  await act(async () => fireEvent.click(button("Hold updates")))
  expect(screen.getByText(/^Hold updates of statefulset/)).toBeTruthy()
  // The question bar is below the heading, so it comes before the section button.
  const [confirm] = screen.getAllByRole("button", { name: "Hold updates" })
  await act(async () => fireEvent.click(confirm))
  await screen.findByText("Updates held")

  const next = await screen.findByRole("button", {
    name: `Update ${SET}-2 only`,
  })
  await act(async () => fireEvent.click(next))
  await screen.findByText(new RegExp(`^Update ${SET}-2 of statefulset`))
  const [update] = screen.getAllByRole("button", {
    name: `Update ${SET}-2 only`,
  })
  await act(async () => fireEvent.click(update))
  await waitFor(() => expect(sent).toHaveLength(2))
  expect(
    sent.map(({ patch }) => (patch.body as { value: unknown }[])[0].value),
  ).toEqual([{ partition: 3 }, { partition: 2 }])
})

it("when Read-only, the ordinal table stays visible and only the operations are disabled", async () => {
  const { sent } = await openSet({ writable: false })
  expect(screen.getByText(`2 · ${SET}-2`)).toBeTruthy()
  const hold = button("Hold updates")
  expect(hold.getAttribute("aria-disabled")).toBe("true")
  await act(async () => fireEvent.click(hold))
  expect(screen.queryByText(/^Hold updates of statefulset/)).toBeNull()
  expect(sent).toEqual([])
})
