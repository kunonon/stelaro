import { cleanup, fireEvent, screen, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  fakeApi,
  manifestText,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const dialog = () => within(screen.getByRole("dialog"))

// A fake cluster with a Pod's owner ReplicaSet and the Deployment above it (with Helm annotations).
async function openOwnedPod() {
  const { api } = fakeApi()
  const { getResource } = api
  const reference = (kind: string, name: string) => [
    {
      apiVersion: "apps/v1",
      kind,
      name,
      uid: `uid-of-${name}`,
      controller: true,
    },
  ]
  api.getResource = async (connectionId, target) => {
    const body = (await getResource(connectionId, target)) as {
      metadata: Record<string, unknown>
    }
    if (target.kind.kind === "Pod")
      body.metadata.ownerReferences = reference("ReplicaSet", "web-7c9f")
    return body
  }
  const readObject = vi.spyOn(api, "readObject")
  readObject.mockImplementation(async (_, { kind, name }) => ({
    kind: "read",
    readAt: 1,
    object: {
      apiVersion: "apps/v1",
      kind: kind.kind,
      metadata: {
        name,
        uid: `uid-of-${name}`,
        namespace: "kube-system",
        ...(kind.kind === "ReplicaSet"
          ? { ownerReferences: reference("Deployment", "web") }
          : {
              annotations: {
                "meta.helm.sh/release-name": "shop",
                "meta.helm.sh/release-namespace": "kube-system",
              },
            }),
      },
    },
  }))
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  // The contents of the YAML tab are also drawn, hidden.
  await dialog().findAllByText(/which is managed by/)
  return { readObject }
}

it("Managed by opens the detail of the top owner", async () => {
  await openOwnedPod()
  const value = dialog().getByText("Managed by", { selector: "dt" })
    .nextElementSibling as HTMLElement
  expect([...value.children].map((line) => line.textContent)).toEqual([
    "ReplicaSet web-7c9f",
    "Deployment web, which is managed by Helm release kube-system/shop (from annotations)",
  ])
  fireEvent.click(
    within(value).getByRole("button", { name: "Open Deployment/web" }),
  )
  await dialog().findByRole("heading", { name: "web" })
})

it("the YAML tab line uses the same read as the overview, and with unsaved edits asks before leaving by link", async () => {
  const { readObject } = await openOwnedPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const line = dialog().getByText(/^Managed by/, { selector: "p > span" })
    .parentElement as HTMLElement
  expect(line.textContent).toBe(
    "Managed by Deployment web, which is managed by Helm release kube-system/shop (from annotations)",
  )
  // The owner ReplicaSet and Deployment once each. The ServiceAccount read for Cloud identity is
  // not counted.
  const owners = readObject.mock.calls.filter(
    ([, { kind }]) => kind.kind !== "ServiceAccount",
  )
  expect(owners).toHaveLength(2)

  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: `${manifestText()}# note\n` },
  })
  fireEvent.click(
    within(line).getByRole("button", {
      name: "Open Deployment/web",
    }),
  )
  expect(screen.getByRole("alert").textContent).toContain(
    "Discard unsaved changes?",
  )
  expect(dialog().getByRole("heading", { name: "pods-1" })).toBeTruthy()
})

it("changing YAML says the manager may revert it, but not before a change or for comment-only edits", async () => {
  await openOwnedPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const edit = (text: string) =>
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: { value: `${manifestText()}${text}` },
    })
  const reverts = () =>
    screen.queryByRole("list", { name: "What may undo this change" })
  expect(reverts()).toBeNull()
  edit("# note\n")
  expect(reverts()).toBeNull()
  edit("extra: 1\n")
  expect(reverts()?.textContent).toMatch(
    /^ReplicaSet web-7c9f owns this .+ It may revert this change/,
  )
})
