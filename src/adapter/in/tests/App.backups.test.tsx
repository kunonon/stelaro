import { cleanup, fireEvent, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const veleroKind = (kind: string) => ({
  group: "velero.io",
  version: "v1",
  kind,
  plural: `${kind.toLowerCase()}s`,
  namespaced: true,
  shortNames: [],
})

it("on a cluster with Velero, opening Backups in the PVC detail shows the Schedule and the last Completed", async () => {
  const { api } = fakeApi()
  const { listKinds, readObjects } = api
  api.listKinds = async (...args) => {
    const found = await listKinds(...args)
    return {
      ...found,
      kinds: [...found.kinds, veleroKind("Schedule"), veleroKind("Backup")],
    }
  }
  const lists: Record<string, object[]> = {
    Schedule: [{ metadata: { name: "daily", namespace: "velero" }, spec: {} }],
    Backup: [
      {
        metadata: {
          name: "daily-1",
          namespace: "velero",
          labels: { "velero.io/schedule-name": "daily" },
        },
        spec: {},
        status: {
          phase: "Completed",
          completionTimestamp: "2026-12-01T00:00:00Z",
        },
      },
    ],
  }
  api.readObjects = async (connectionId, kind, options) => {
    const items = lists[kind.kind]
    if (!items) return readObjects(connectionId, kind, options)
    return {
      kind: "read",
      readAt: Date.now(),
      table: {
        columns: [],
        truncated: false,
        rows: items.map((object, at) => ({
          key: String(at),
          name: "",
          namespace: null,
          cells: [],
          object,
        })),
      },
    }
  }
  await openCluster(api)
  fireEvent.click(
    screen.getByRole("button", { name: "PersistentVolumeClaims" }),
  )
  fireEvent.click(
    await screen.findByRole("cell", { name: "persistentvolumeclaims-1" }),
  )
  fireEvent.click(await screen.findByRole("button", { name: "Backups" }))
  expect(
    await screen.findByRole("button", { name: "Open Schedule/daily" }),
  ).toBeTruthy()
  expect(screen.getByText("daily-1")).toBeTruthy()
  expect(screen.getByText(/can be restored/)).toBeTruthy()
})
