import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { WorkloadEvents } from "@/adapter/in/components/WorkloadEvents"
import type { WorkloadEventsSection } from "@/adapter/in/hooks/useWorkloadEvents"

afterEach(cleanup)

const EMPTY: WorkloadEventsSection = {
  rows: [],
  notes: [],
  selfNotes: [],
  unmatched: { self: 0, owned: 0 },
  error: "",
  readAt: null,
  refresh: () => {},
}

const draw = (events: Partial<WorkloadEventsSection>, owned = true) =>
  render(
    <WorkloadEvents
      events={{ ...EMPTY, ...events }}
      owned={owned}
      onOwnedChange={() => {}}
      openRelated={() => null}
    />,
  )

const NONE = "No events for this resource or the objects it owns now"
const FOOTNOTE =
  "Last exit and Condition rows show only each container's previous exit and each condition's last change."

it("does not show the empty text when something is missing", () => {
  draw({})
  expect(screen.getByText(NONE)).toBeTruthy()
  cleanup()
  draw({ notes: ["Couldn't read Pods, so their events are missing: denied"] })
  expect(screen.queryByText(NONE)).toBeNull()
  expect(screen.getByText(/Couldn't read Pods/)).toBeTruthy()
  cleanup()
  draw({ unmatched: { self: 0, owned: 2 } })
  expect(screen.queryByText(NONE)).toBeNull()
  expect(screen.getByText(/^2 events name one of these objects/)).toBeTruthy()
})

it("without owned resources, shows no notice about them and only states that the object itself has none", () => {
  draw({ notes: ["about pods"], unmatched: { self: 0, owned: 2 } }, false)
  expect(screen.queryByText("about pods")).toBeNull()
  expect(screen.getByText("No events")).toBeTruthy()
  cleanup()
  draw({ unmatched: { self: 1, owned: 2 } }, false)
  expect(screen.getByText(/^1 event names this resource but/)).toBeTruthy()
})

it("shows loading until loaded, and only the reason if it cannot be read", () => {
  draw({ rows: null })
  expect(screen.getByText("Loading events…")).toBeTruthy()
  cleanup()
  draw({ rows: null, error: "events is forbidden" })
  expect(screen.getByRole("alert").textContent).toBe("Events is forbidden")
  expect(screen.queryByText("Loading events…")).toBeNull()
  expect(screen.queryByText(NONE)).toBeNull()
})

it("writes below the table that only the last one remains when there is a last termination or Condition row", () => {
  const row = {
    key: "a",
    at: 0,
    lastSeen: "1m",
    type: "Condition",
    reason: "Ready",
    object: "job/sync",
    target: null,
    owned: false,
    message: "Ready is True",
  }
  draw({ rows: [row] })
  expect(screen.getByText(FOOTNOTE)).toBeTruthy()
  cleanup()
  draw({ rows: [{ ...row, type: "Normal" }] })
  expect(screen.queryByText(FOOTNOTE)).toBeNull()
})
