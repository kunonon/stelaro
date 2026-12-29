import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ManifestVersions } from "@/adapter/in/components/manifest/ManifestVersions"
import type { VersionsView } from "@/adapter/in/hooks/useSavedVersions"

vi.mock("@/adapter/in/ui/diff-viewer", () => ({
  default: ({ original, modified }: { original: string; modified: string }) => (
    <output data-testid="diff">{`${original}|${modified}`}</output>
  ),
}))
afterEach(cleanup)

const view = (changes: Partial<VersionsView> = {}): VersionsView => ({
  options: [
    { at: 2, label: "Saved at 12:02:00" },
    { at: 1, label: "Saved at 12:01:00" },
  ],
  selected: 2,
  onSelect: vi.fn(),
  before: "now",
  after: "undone",
  restored: ["spec.a"],
  skipped: [],
  error: "",
  readError: "",
  reading: false,
  dropped: false,
  notice: "",
  onCopy: vi.fn(),
  onEdit: vi.fn(),
  onClose: vi.fn(),
  ...changes,
})
const page = (versions: VersionsView, readOnly = false) => (
  <ManifestVersions
    versions={versions}
    readOnly={readOnly}
    colorScheme="dark"
  />
)
const button = (name: string) => screen.getByRole("button", { name })
const editable = () =>
  button("Edit this version").getAttribute("aria-disabled") !== "true"

it("picks a save, views the diff between current and reverted content, and puts it into the body or copies it", async () => {
  const versions = view({ skipped: ["spec.image"], dropped: true })
  render(page(versions))
  expect((await screen.findByTestId("diff")).textContent).toBe("now|undone")
  expect(
    screen.getByText(/^Changed again after this save/).textContent,
  ).toContain("spec.image")
  expect(screen.getByText(/^Older saves are not kept/)).toBeTruthy()
  fireEvent.change(screen.getByRole("combobox", { name: "Save to undo" }), {
    target: { value: "1" },
  })
  expect(versions.onSelect).toHaveBeenCalledWith(1)
  button("Edit this version").click()
  button("Copy as diff").click()
  expect(versions.onEdit).toHaveBeenCalledTimes(1)
  expect(versions.onCopy).toHaveBeenCalledTimes(1)
})

it("with no fields to revert, irreversible, or readonly, blocks putting into the body and gives the reason", async () => {
  const { rerender } = render(page(view({ restored: [] })))
  expect(screen.getByRole("status").textContent).toContain(
    "already have their earlier values",
  )
  expect(screen.queryByTestId("diff")).toBeNull()
  expect(editable()).toBe(false)

  rerender(page(view({ restored: [], error: "Could not merge." })))
  expect(screen.getByRole("alert").textContent).toBe("Could not merge.")
  expect(editable()).toBe(false)

  // Even in readonly, no empty diff is shown below the reason it cannot be reverted
  rerender(
    page(view({ restored: [], error: "Could not merge.", after: "" }), true),
  )
  expect(screen.getByRole("alert").textContent).toBe("Could not merge.")
  expect(screen.queryByText("- Current version")).toBeNull()

  rerender(page(view(), true))
  expect(editable()).toBe(false)
  // Reading and copying are possible even in readonly
  expect(await screen.findByTestId("diff")).toBeTruthy()
  expect(button("Copy as diff").getAttribute("aria-disabled")).not.toBe("true")
})

it("when the current content cannot be re-read, shows the reason and that this is the last read content, keeping the diff", async () => {
  render(page(view({ readError: "Could not read the latest version: No." })))
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not read the latest version: No.",
  )
  expect(screen.getByText(/is the last one that was read/)).toBeTruthy()
  expect(await screen.findByTestId("diff")).toBeTruthy()
})

it("while re-reading the current content, keeps the diff of the last read content and shows that it is reading", async () => {
  const { rerender } = render(page(view({ reading: true })))
  expect(screen.getByText("Reading the latest version…")).toBeTruthy()
  expect((await screen.findByTestId("diff")).textContent).toBe("now|undone")
  rerender(page(view()))
  expect(screen.queryByText("Reading the latest version…")).toBeNull()
})
