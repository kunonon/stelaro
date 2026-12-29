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
  chooseAction,
  fakeApi,
  manifestText,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import type { ChangeOutcome } from "@/domain/change"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
afterEach(cleanup)

const button = (name: string) => screen.getByRole("button", { name })
const map = (name: string, more = "") =>
  `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ${name}\n  namespace: default\n${more}`
const panes = () =>
  screen
    .queryAllByRole("dialog")
    .map((pane) => within(pane).getAllByRole("heading")[0].textContent)
// The topmost pane.
const top = () => {
  const all = screen.getAllByRole("dialog")
  return within(all[all.length - 1])
}
const paste = (text: string) =>
  fireEvent.change(top().getByRole("textbox", { name: "Manifest" }), {
    target: { value: text },
  })
// The item takes effect after the menu has closed, so wait until then.
async function choose(trigger: HTMLElement, name: string) {
  trigger.focus()
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole("menuitem", { name }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await act(async () => {})
}
const fromConnection = (name: string) =>
  choose(
    within(screen.getByRole("group", { name: "Connection" })).getByRole(
      "button",
      { name: /^dev/ },
    ),
    name,
  )

const refusing = (
  fake: ReturnType<typeof fakeApi>,
  name: string,
  [code, error]: [number, string] = [422, "not valid"],
) => {
  const apply = fake.api.applyManifest
  const refused = new Set([name])
  fake.api.applyManifest = async (id, manifest, ...rest) => {
    const { metadata } = manifest as { metadata: { name: string } }
    return refused.has(metadata.name)
      ? ({
          kind: "rejected",
          code,
          error,
          conflict: false,
          replaced: false,
          changed: false,
          causes: [],
        } satisfies ChangeOutcome)
      : apply(id, manifest, ...rest)
  }
  return refused
}

it("creating from multiple documents via the New menu, opening a row after a stop asks, noting that some remain", async () => {
  const fake = fakeApi()
  const refused = refusing(fake, "two")
  await openCluster(fake.api)
  await choose(button("More ways to create"), "New From YAML…")
  expect(panes()).toEqual(["New From YAML"])
  paste(`${map("one")}---\n${map("two")}---\n${map("three")}`)
  fireEvent.click(button("Create 3 resources"))
  expect(await screen.findByText(/^Stopped at ConfigMap two/)).toBeTruthy()
  expect(fake.applied).toHaveLength(1)

  fireEvent.click(button("Open ConfigMap one"))
  expect(screen.getByRole("alert").textContent).toBeTruthy()
  fireEvent.click(button("Keep editing"))
  expect(panes()).toEqual(["New From YAML"])

  // After fixing, only the rest is sent.
  refused.clear()
  fireEvent.click(button("Create 2 resources"))
  expect(await screen.findByText("Created 3 resources")).toBeTruthy()
  expect(
    fake.applied.map(
      ({ manifest }) =>
        (manifest as { metadata: { name: string } }).metadata.name,
    ),
  ).toEqual(["one", "two", "three"])

  // Once all are created, open without asking.
  fireEvent.click(button("Open ConfigMap three"))
  await waitFor(() => expect(panes()).toEqual(["three"]))
})

it("putting an existing item back to resend removes the pressed button, so focus moves to the create button", async () => {
  const fake = fakeApi()
  refusing(fake, "one", [409, 'configmaps "one" already exists'])
  await openCluster(fake.api)
  await choose(button("More ways to create"), "New From YAML…")
  paste(map("one"))
  fireEvent.click(button("Create 1 resource"))
  const again = await screen.findByRole("button", {
    name: "Try ConfigMap one again",
  })
  again.focus()
  fireEvent.click(again)
  expect(screen.queryByRole("button", { name: /^Try/ })).toBeNull()
  expect(document.activeElement).toBe(button("Create 1 resource"))
})

it("one created over the detail pane can be opened from the result row, and Back returns to the original", async () => {
  await openCluster(fakeApi().api)
  await openPod()
  // The list cannot be pressed with the detail pane open, so open from the unseen button.
  await choose(
    screen.getByRole("button", { name: "More ways to create", hidden: true }),
    "New From YAML…",
  )
  paste(map("one"))
  fireEvent.click(top().getByRole("button", { name: "Create 1 resource" }))
  expect(
    await screen.findByText("Created ConfigMap one in default"),
  ).toBeTruthy()
  fireEvent.click(button("Open the resource"))
  await waitFor(() => expect(panes()).toEqual(["one"]))
  expect(screen.getByRole("button", { name: /^Back/ })).toBeTruthy()
})

it("while Read-only, New From YAML cannot be chosen, and switching after opening cannot create", async () => {
  const fake = fakeApi()
  await openCluster(fake.api)
  await choose(button("More ways to create"), "New From YAML…")
  paste(map("one"))
  act(() =>
    fake.readOnly.set(
      Object.fromEntries(
        Object.keys(fake.readOnly.states).map((id) => [
          id,
          { kind: "readOnly" as const },
        ]),
      ),
    ),
  )
  const create = button("Create 1 resource")
  expect(create.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(create)
  expect(fake.applied).toEqual([])
  // The half-written text remains.
  expect(manifestText()).toBe(map("one"))
  fireEvent.click(top().getByRole("button", { name: "Close" }))
  fireEvent.click(button("Discard"))
  await waitFor(() => expect(panes()).toEqual([]))
  fireEvent.click(button("More ways to create"))
  const item = await screen.findByRole("menuitem", { name: /New From YAML/ })
  expect(item.getAttribute("aria-disabled")).toBe("true")
})

it("opens compare from the cluster name menu, works when Read-only, and pasted text survives the YAML tab", async () => {
  const fake = fakeApi()
  fake.api.readObject = async (_id, { kind, name, namespace }) =>
    name === "same"
      ? {
          kind: "read",
          readAt: 1,
          object: {
            apiVersion: "v1",
            kind: kind.kind,
            metadata: { name, namespace },
            data: { a: "x" },
          },
        }
      : { kind: "refused", code: 404, error: "not found", retryable: false }
  await openCluster(fake.api, undefined, undefined, { writable: false })
  await fromConnection("Compare YAML…")
  expect(panes()).toEqual(["Compare YAML"])
  const text = `${map("same", "data: {a: b}\n")}---\n${map("gone")}`
  paste(text)
  fireEvent.click(button("Compare"))
  expect(
    await screen.findByText(/^1 different, 1 not in cluster\. Read at/),
  ).toBeTruthy()
  fireEvent.click(button("ConfigMap same"))
  const row = (await screen.findByText("data.a")).closest("tr")
  expect([...(row?.cells ?? [])].map(({ textContent }) => textContent)).toEqual(
    ["data.a", "b", "x"],
  )

  fireEvent.click(button("Open the YAML of ConfigMap same"))
  await waitFor(() => expect(panes()).toEqual(["same"]))
  expect(
    screen.getByRole("tab", { name: "YAML" }).getAttribute("aria-selected"),
  ).toBe("true")
  await fromConnection("Compare YAML…")
  expect(
    top().getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" }).value,
  ).toBe(text)
  expect(fake.applied).toEqual([])
})

it("from the Deployment Actions, opens a filled Service body on the creation screen", async () => {
  const fake = fakeApi()
  fake.api.readObjects = async () => ({
    kind: "refused",
    code: 403,
    error: "no list",
    retryable: false,
  })
  await openCluster(fake.api)
  fireEvent.click(button("Deployments"))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  await waitFor(() => expect(button("Actions")).toBeTruthy())
  await act(async () => {})
  await chooseAction("Create service…")
  await waitFor(() => expect(panes()).toEqual(["deployments-1", "New Service"]))
  const text = top().getByRole<HTMLTextAreaElement>("textbox", {
    name: "Manifest",
  }).value
  expect(text).toContain("name: deployments-1")
  expect(text).toContain("app: web")
  expect(
    top().getByText(/^Could not check whether pods of other workloads/),
  ).toBeTruthy()
  expect(fake.applied).toEqual([])
})
