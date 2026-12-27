import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ManifestComparison } from "@/adapter/in/components/manifest/ManifestComparison"
import type { ComparisonView } from "@/adapter/in/hooks/useManifestComparison"
import { READ_ONLY } from "@/domain/write-access"

vi.mock(
  "@/adapter/in/ui/diff-viewer",
  () => import("@/adapter/in/tests/fake-ui"),
)
afterEach(cleanup)

function show(change: Partial<ComparisonView> = {}) {
  const comparison: ComparisonView = {
    tabs: [
      {
        id: "t2",
        name: "staging",
        access: READ_ONLY,
        connectionId: "c2",
        signIn: false,
      },
    ],
    tabId: "t2",
    onTab: vi.fn(),
    namespace: "shop",
    onNamespace: vi.fn(),
    name: "db",
    onName: vi.fn(),
    blocked: null,
    comparing: false,
    onCompare: vi.fn(),
    problem: "",
    stale: "",
    result: null,
    all: false,
    onAll: vi.fn(),
    unsaved: false,
    onClose: vi.fn(),
    ...change,
  }
  render(<ManifestComparison comparison={comparison} colorScheme="dark" />)
  return comparison
}
const RESULT = {
  names: { own: "db in shop on dev", other: "db in shop on staging" },
  before: "a: 1\n",
  after: "a: 1\n",
  removed: ["metadata.uid"],
  keys: null,
}

it("states per-key results for a Secret, and does not write no differences when only values differ", () => {
  show({
    result: {
      ...RESULT,
      keys: [
        { name: "user", state: "same" },
        { name: "password", state: "different" },
      ],
    },
  })
  const cells = screen.getAllByRole("row").map((row) => row.textContent)
  expect(cells).toEqual(["KeyValue", "userSame", "passwordDifferent"])
  expect(screen.getByRole("status").textContent).toBe(
    "Only the values of some keys differ.",
  )
})

it("reports equality together with the fact that some fields were not compared, and offers an action to show everything", () => {
  const { onAll } = show({ result: RESULT, unsaved: true })
  expect(screen.getByRole("status").textContent).toBe(
    "No differences in the fields that are compared.",
  )
  screen.getByText("metadata.uid")
  screen.getByText("Unsaved changes are not compared.")
  fireEvent.click(screen.getByRole("checkbox", { name: "Show all fields" }))
  expect(onAll).toHaveBeenCalledWith(true)
})

it("shows the reason as a warning when the other side cannot be read", () => {
  show({ problem: "There is no Secret db in namespace shop in staging." })
  expect(screen.getByRole("alert").textContent).toBe(
    "There is no Secret db in namespace shop in staging.",
  )
})
