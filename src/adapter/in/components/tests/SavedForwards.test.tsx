import { act, cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { SavedForwards } from "@/adapter/in/components/forwards/SavedForwards"
import type { SavedForwardRow } from "@/adapter/in/hooks/useSavedForwards"

afterEach(cleanup)

const row = (extra: Partial<SavedForwardRow> = {}): SavedForwardRow => ({
  key: "a",
  cluster: "staging",
  forward: {
    namespace: "default",
    target: { kind: "/Service", name: "api" },
    port: 80,
    localPort: 8080,
  },
  running: null,
  starting: false,
  error: "",
  onStart: vi.fn(),
  onRemove: vi.fn(),
  ...extra,
})
const panel = (rows: SavedForwardRow[], clusters = false) => (
  <div role="tabpanel" tabIndex={-1}>
    <SavedForwards rows={rows} onStartAll={vi.fn()} clusters={clusters} />
  </div>
)

it("keeps focus on the row when the pressed Start button is removed", () => {
  const { rerender } = render(panel([row()]))
  act(() => screen.getByRole("button", { name: "Start svc/api:80" }).focus())
  rerender(panel([row({ running: 8080 })]))
  expect(document.activeElement).toBe(screen.getByRole("listitem"))
})

it("moves focus to the surrounding tab panel, because removing the last entry removes the whole section", () => {
  const { rerender } = render(panel([row()]))
  act(() => screen.getByRole("button", { name: /^Remove saved/ }).focus())
  rerender(panel([]))
  expect(document.activeElement).toBe(screen.getByRole("tabpanel"))
})

it("in the list of all clusters, rows differing only in namespace can be told apart by button names", () => {
  const { forward } = row()
  render(
    panel(
      [row(), row({ key: "b", forward: { ...forward, namespace: "blue" } })],
      true,
    ),
  )
  expect(
    screen
      .getAllByRole("button", { name: /^Start svc/ })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([
    "Start svc/api:80 in staging, namespace default",
    "Start svc/api:80 in staging, namespace blue",
  ])
})
