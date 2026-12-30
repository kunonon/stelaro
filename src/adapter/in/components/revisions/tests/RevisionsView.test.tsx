import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { RevisionsView } from "@/adapter/in/components/revisions/RevisionsView"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import { fakeRevision } from "@/domain/tests/fake-revision"

vi.mock(
  "@/adapter/in/ui/diff-viewer",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

type History = NonNullable<WorkloadSections["history"]>
const show = (history: Partial<History> | null, podsError = "") =>
  render(
    <RevisionsView
      history={
        history && {
          owned: [fakeRevision("a", 1)],
          newest: "a",
          note: "",
          pending: false,
          read: true,
          truncated: false,
          error: "",
          members: { pods: [], others: 0, unknown: 0, truncated: false },
          counts: new Map(),
          ...history,
        }
      }
      podsError={podsError}
      onPreview={() => {}}
      colorScheme="dark"
    />,
  ).container.textContent

it("says so when only one remains; does not say there is none when the list is cut off", () => {
  expect(show({})).toContain("No earlier revision is kept.")
  const cut = show({ truncated: true })
  expect(cut).toContain("Only some of the revisions could be loaded.")
  expect(cut).not.toContain("No earlier revision")
})

it("shows the API server's reason when revisions cannot be read, without saying there is no history", () => {
  const text = show({ read: false, owned: [], error: "forbidden" })
  expect(text).toBe("Could not read revisions: forbidden")
  expect(show(null)).toContain("label selector could not be read")
})

it("writes undeterminable, not 0, with the reason when Pods cannot be counted", () => {
  const cell = () => screen.getAllByRole("cell")[4].textContent
  const text = show({ members: null, counts: null }, "pods is forbidden")
  expect(text).toContain("Pods could not be counted: pods is forbidden")
  expect(cell()).toBe("Can't tell")
  cleanup()
  // While reading
  show({ members: null, counts: null })
  expect(cell()).toBe("…")
  cleanup()
  show({})
  expect(cell()).toBe("0")
})

it("while the current revision is undeterminable, marks no row and shows the reason", () => {
  const text = show({
    newest: null,
    note: "The current template has no revision yet.",
    owned: [fakeRevision("b", 2), fakeRevision("a", 1)],
  })
  expect(text).toContain("The current template has no revision yet.")
  expect(text).not.toContain("(current)")
  expect(screen.getAllByRole("button")).toHaveLength(2)
})
