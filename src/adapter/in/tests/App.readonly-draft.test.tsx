import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  fakeApi,
  manifestText,
  openCluster,
  openPod,
  reviewAndSave,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"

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

const NOTE = "Draft only. Nothing is sent to the cluster."
const button = (name: string) => screen.getByRole("button", { name })
const isDisabled = (name: string) =>
  button(name).getAttribute("aria-disabled") === "true"
const body = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" })

// Opens a Pod's YAML in a read-only tab and presses Draft a change.
async function startDraft() {
  const fake = fakeApi()
  const apply = vi.spyOn(fake.api, "applyManifest")
  const { desktop, clipboard } = fakeDesktopApi()
  await openCluster(fake.api, undefined, desktop, { writable: false })
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  expect(body().readOnly).toBe(true)
  expect(screen.queryByText(NOTE)).toBeNull()
  fireEvent.click(button("Draft a change"))
  return { ...fake, apply, clipboard }
}
const change = () =>
  fireEvent.change(body(), {
    target: { value: manifestText().replace("nginx:latest", "nginx:1.27") },
  })

it("can write just the body and copy it while read-only; save cannot be pressed and no check request is sent", async () => {
  const { apply, clipboard } = await startDraft()
  expect(screen.getByText(NOTE)).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Draft a change" })).toBeNull()
  expect(body().readOnly).toBe(false)
  expect(isDisabled("Copy as diff")).toBe(true)

  change()
  expect(isDisabled("Review and save")).toBe(true)
  fireEvent.click(button("Review and save"))

  fireEvent.click(button("Copy as diff"))
  await screen.findByText("Copied")
  expect(clipboard.text).toContain("Draft, not applied")
  expect(clipboard.text).toMatch(/^\+ .*nginx:1\.27$/m)
  fireEvent.click(button("Copy YAML"))
  await waitFor(() => expect(clipboard.text).toMatch(/^apiVersion/))
  expect(clipboard.text).toContain("nginx:1.27")
  expect(clipboard.text).not.toMatch(/^status:|resourceVersion/m)

  // Cannot be copied while there are errors.
  fireEvent.change(body(), { target: { value: "kind: [" } })
  expect(isDisabled("Copy YAML")).toBe(true)
  expect(isDisabled("Copy as diff")).toBe(true)
  expect(apply).not.toHaveBeenCalled()
})

it("the same draft can be saved after Writable, and going back to read-only starts from read-only", async () => {
  const { applied } = await startDraft()
  change()
  const draft = manifestText()
  fireEvent.click(button("Read-only"))
  await waitFor(() => expect(isDisabled("Review and save")).toBe(false))
  expect(manifestText()).toBe(draft)
  expect(screen.queryByText(NOTE)).toBeNull()

  fireEvent.click(button("Writable"))
  // While written edits remain, lock save and show it alongside the button to start writing again.
  await screen.findByRole("button", { name: "Draft a change" })
  expect(isDisabled("Review and save")).toBe(true)
  expect(body().readOnly).toBe(true)
  expect(manifestText()).toBe(draft)

  fireEvent.click(button("Read-only"))
  await waitFor(() => expect(isDisabled("Review and save")).toBe(false))
  await reviewAndSave()
  await waitFor(() => expect(applied).toHaveLength(1))
  expect(JSON.stringify(applied[0].manifest)).toContain("nginx:1.27")
})

it("closing with a draft asks as for unsaved edits", async () => {
  await startDraft()
  change()
  fireEvent.click(button("Close"))
  expect(
    within(screen.getByRole("alert")).getByRole("button", { name: "Discard" }),
  ).toBeTruthy()
  expect(manifestText()).toContain("nginx:1.27")
})

it("for a Secret, offers no draft and keeps save locked", async () => {
  const { api } = fakeApi()
  await openCluster(api, undefined, undefined, { writable: false })
  fireEvent.click(button("Secrets"))
  fireEvent.click(await screen.findByRole("cell", { name: "secrets-1" }))
  await screen.findByRole("dialog")
  fireEvent.click(await screen.findByRole("tab", { name: "YAML" }))
  expect(isDisabled("Review and save")).toBe(true)
  expect(screen.queryByRole("button", { name: "Draft a change" })).toBeNull()
})
