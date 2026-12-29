import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  canOnlyRead,
  fakeApi,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import type { ResourceTable } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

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

const PASSWORD = "p4ss-one"
const template = (image: string, labels: object = {}) => ({
  metadata: { labels: { app: "web", ...labels } },
  spec: {
    containers: [
      { name: "app", image, env: [{ name: "DB_PASSWORD", value: PASSWORD }] },
    ],
  },
})
const OLD = template("web:1", { "pod-template-hash": "aaa" })

// Opens web:2 of the Deployment. There are two revisions.
async function openRevisions(
  options?: { writable: boolean },
  prepare?: (api: ClusterApi) => void,
) {
  const fake = fakeApi()
  const state = { image: "web:2", paused: false }
  const baseGet = fake.api.getResource
  const body = async (...args: Parameters<typeof baseGet>) => {
    const object = (await baseGet(...args)) as { metadata: object }
    const generation = state.image === "web:1" ? 2 : 1
    const now = {
      ...object,
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { ...object.metadata, generation },
      spec: {
        replicas: 1,
        ...(state.paused && { paused: true }),
        selector: { matchLabels: { app: "web" } },
        template: template(state.image),
      },
      status: {
        observedGeneration: generation,
        replicas: 1,
        updatedReplicas: 1,
        readyReplicas: 1,
        availableReplicas: 1,
      },
    }
    return now
  }
  fake.api.getResource = body
  const uid = "uid-of-body"
  const replicaSet = (name: string, number: number, template: object) => ({
    metadata: {
      name,
      uid: `uid-${name}`,
      creationTimestamp: "2026-12-23T00:00:00Z",
      ownerReferences: [{ controller: true, uid }],
      annotations: {
        "deployment.kubernetes.io/revision": String(number),
        "kubernetes.io/change-cause": `reason ${number}`,
      },
    },
    spec: { template },
  })
  // On rollback, the controller makes the restored revision's number the latest.
  const setsNow = () => [
    replicaSet("web-aaa", state.image === "web:1" ? 3 : 1, OLD),
    replicaSet("web-bbb", 2, template("web:2", { "pod-template-hash": "bbb" })),
  ]
  const lists: string[] = []
  fake.api.readObjects = async (_connectionId, kind) => {
    lists.push(kind.plural)
    const table: ResourceTable = {
      columns: [],
      truncated: false,
      rows:
        kind.kind === "ReplicaSet"
          ? setsNow().map((object) => ({
              key: object.metadata.uid,
              name: object.metadata.name,
              namespace: "shop",
              cells: [],
              object,
            }))
          : [],
    }
    return { kind: "read", readAt: 1, table }
  }
  fake.api.readObject = async (connectionId, target) => {
    const set = setsNow().find(({ metadata }) => metadata.name === target.name)
    return target.kind.kind === "Deployment"
      ? { kind: "read", readAt: 1, object: await body(connectionId, target) }
      : set
        ? { kind: "read", readAt: 1, object: set }
        : { kind: "refused", code: 404, error: "not found", retryable: false }
  }
  prepare?.(fake.api)
  await openCluster(fake.api, undefined, undefined, options)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Revisions" }))
  await screen.findByText("2 (current)", { selector: "td" })
  const panel = screen.getByRole("tabpanel", { name: "Revisions" })
  const table = within(panel).getByRole("table")
  return { ...fake, state, lists, table }
}
const button = (name: string | RegExp) => screen.getByRole("button", { name })

it("compares revisions, opens the working screen from a row and rolls back, shows a result row and returns", async () => {
  const { table, state, rolledBack } = await openRevisions()
  const rows = within(table).getAllByRole("row")
  expect(rows[1].textContent).toContain("2 (current)")
  expect(rows[1].textContent).toContain("reason 2")
  expect(rows[2].textContent).toContain("reason 1")
  expect(within(rows[1]).queryByRole("button")).toBeNull()
  expect(screen.getByText("1 field changed in the pod template.")).toBeTruthy()
  const diff = await screen.findByRole("region", { name: "Diff" })
  expect(diff.textContent).toContain("image: web:1")
  expect(diff.textContent).toContain("<hidden>")
  // The YAML tab contents are also drawn hidden, so look only inside this tab.
  const panel = screen.getByRole("tabpanel", { name: "Revisions" })
  expect(panel.textContent).not.toContain(PASSWORD)

  fireEvent.click(button("Preview rollback to revision 1"))
  const work = await screen.findByRole("region", {
    name: "Roll back to revision 1",
  })
  expect(within(work).getByText(/^Roll back deployment/)).toBeTruthy()
  const confirm = await within(work).findByRole("button", {
    name: "Roll back to revision 1",
  })
  await waitFor(() =>
    expect(confirm.getAttribute("aria-disabled")).not.toBe("true"),
  )
  state.image = "web:1"
  await act(async () => fireEvent.click(confirm))
  expect(rolledBack).toHaveLength(1)
  expect(rolledBack[0].rollback).toEqual({
    revision: { name: "web-aaa", uid: "uid-web-aaa" },
    seen: { current: template("web:2"), revision: OLD },
    resume: false,
  })
  await screen.findByText(/^Rolled back to revision 1\. Up to date/)
  expect(
    screen.getByRole("tab", { name: "Revisions", selected: true }),
  ).toBeTruthy()
  // In the list after rollback, revision 1 becomes the current one numbered 3, and focus is not
  // lost.
  await screen.findByText("3 (current)", { selector: "td" })
  expect(document.activeElement).not.toBe(document.body)
})

it("in Read-only, comparing and confirming work; only the rollback button is disabled", async () => {
  const { rolledBack } = await openRevisions({ writable: false })
  fireEvent.click(button("Preview rollback to revision 1"))
  const confirm = await screen.findByRole("button", {
    name: "Roll back to revision 1",
  })
  await screen.findByText("1 field changed in the pod template")
  expect(confirm.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(confirm)
  await act(async () => {})
  expect(rolledBack).toEqual([])
})

// The reason it cannot be pressed (the text aria-describedby points to).
const reasonOf = (element: HTMLElement) =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join("")

it("without permission to change, shows the diff and disables only the rollback button with a reason", async () => {
  const { rolledBack } = await openRevisions(undefined, canOnlyRead)
  fireEvent.click(button("Preview rollback to revision 1"))
  await screen.findByText("1 field changed in the pod template")
  const confirm = button("Roll back to revision 1")
  await waitFor(() =>
    expect(reasonOf(confirm)).toContain(
      "not allowed to patch deployments.apps in",
    ),
  )
  fireEvent.click(confirm)
  await act(async () => {})
  expect(rolledBack).toEqual([])
})

it("outside the writable scope, gives that reason on the rollback button", async () => {
  const { api } = await openRevisions()
  const access = {
    kind: "writable" as const,
    scope: { kind: "namespace" as const, name: "team-b" },
    until: null,
  }
  await act(() => api.setWriteAccess("c1", access, access))
  fireEvent.click(button("Preview rollback to revision 1"))
  const confirm = await screen.findByRole("button", {
    name: "Roll back to revision 1",
  })
  expect(reasonOf(confirm)).toContain("Writable only in team-b")
})

it("cannot roll back while a heading action is sending, and heading actions are disabled while rolling back", async () => {
  const { api } = await openRevisions()
  let finish = () => {}
  const waiting = new Promise<void>((resolve) => {
    finish = resolve
  })
  const { changeObject, rollBack } = api
  api.changeObject = async (...args) => {
    await waiting
    return changeObject(...args)
  }
  fireEvent.click(button("Restart"))
  await act(async () => {})
  const restarts = screen.getAllByRole("button", { name: /^Restart/ })
  await act(async () => fireEvent.click(restarts[restarts.length - 1]))
  fireEvent.click(button("Preview rollback to revision 1"))
  const confirm = await screen.findByRole("button", {
    name: "Roll back to revision 1",
  })
  await screen.findByText("1 field changed in the pod template")
  expect(reasonOf(confirm)).toContain("A change is being sent")
  await act(async () => finish())
  await waitFor(() =>
    expect(confirm.getAttribute("aria-disabled")).not.toBe("true"),
  )

  api.rollBack = async (...args) => {
    await new Promise(() => {})
    return rollBack(...args)
  }
  await act(async () => fireEvent.click(confirm))
  expect(reasonOf(button("Scale"))).toContain("A change is being sent")
})

it("the two selects put the smaller number on the left regardless of selection order", async () => {
  await openRevisions()
  const select = (name: string) =>
    screen.getByRole<HTMLSelectElement>("combobox", { name })
  const text = (name: string) => select(name).selectedOptions[0].textContent
  expect([text("Compare revision"), text("with revision")]).toEqual([
    "1",
    "2 (current)",
  ])
  fireEvent.change(select("Compare revision"), {
    target: { value: "uid-web-bbb" },
  })
  expect(screen.getByText("Select two different revisions.")).toBeTruthy()
  fireEvent.change(select("with revision"), {
    target: { value: "uid-web-aaa" },
  })
  expect([text("Compare revision"), text("with revision")]).toEqual([
    "1",
    "2 (current)",
  ])
})
