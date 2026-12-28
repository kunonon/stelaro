import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps, ReactNode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { ConfirmationBar } from "@/adapter/in/components/ConfirmationBar"
import { RolloutSection } from "@/adapter/in/components/overview/RolloutSection"
import { WorkloadTroubleSection } from "@/adapter/in/components/overview/WorkloadTroubleSection"

afterEach(cleanup)

const row = {
  key: "a",
  label: "42",
  number: 42,
  isNew: true,
  ready: 0,
  pods: 1,
  terminating: 1,
  images: [
    { container: "app", image: "registry.example.com/web:2" },
    { container: "proxy", image: "envoy:1" },
  ],
}
const rollout = (change: Partial<ComponentProps<typeof RolloutSection>>) => (
  <RolloutSection
    status={{
      phase: "updating",
      tone: "progressing",
      text: "Updating: 1 of 3 updated",
      settings: [],
    }}
    rows={[row]}
    note=""
    pending={false}
    grouped
    error=""
    unresolved={0}
    truncated={false}
    hasTrouble={false}
    podsError=""
    {...change}
  />
)
const cells = () => screen.getAllByRole("cell").map((cell) => cell.textContent)

it("shows per revision the new mark, Ready, the count being deleted and images per container", () => {
  render(rollout({}))
  expect(cells()).toEqual([
    "42 (new)",
    "0/1",
    "1 +1 terminating",
    "app: registry.example.com/web:2proxy: envoy:1",
  ])
  expect(screen.queryByRole("button", { name: /above$/ })).toBeNull()
})

it("says it has stopped only when stalled, and otherwise only adds a button to the reason section", () => {
  const { rerender } = render(rollout({ hasTrouble: true }))
  expect(screen.getByRole("button", { name: "See why above" })).toBeTruthy()
  rerender(
    rollout({
      hasTrouble: true,
      status: {
        phase: "stalled",
        tone: "failing",
        text: "1 of 3 updated",
        settings: ["Paused: template changes are not rolled out."],
      },
    }),
  )
  expect(
    screen.getByRole("button", { name: "Stalled, see above" }),
  ).toBeTruthy()
  // The word stays in the heading both while open and after closing
  expect(screen.getByText("Stalled")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Rollout" }))
  expect(screen.getByText("Stalled")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Rollout" }))
  expect(
    screen.getByText("Paused: template changes are not rolled out."),
  ).toBeTruthy()
})

it("shows the reason instead of the table when revisions or Pods are unreadable, keeping the verdict, and shows loading while reading", () => {
  const { rerender } = render(
    rollout({ grouped: false, error: "replicasets is forbidden" }),
  )
  expect(
    screen.getByText(
      "Pods cannot be grouped by revision: replicasets is forbidden",
    ),
  ).toBeTruthy()
  expect(screen.getByText("Updating: 1 of 3 updated")).toBeTruthy()
  expect(screen.queryByRole("table")).toBeNull()
  expect(screen.queryByText("Reading revisions…")).toBeNull()

  rerender(rollout({ rows: null, podsError: "pods is forbidden" }))
  expect(
    screen.getByText("Pods cannot be grouped by revision: pods is forbidden"),
  ).toBeTruthy()

  // A StatefulSet can be split even if the list cannot be read
  rerender(rollout({ error: "forbidden", unresolved: 2, truncated: true }))
  expect(screen.getByText("Could not read revisions: forbidden")).toBeTruthy()
  expect(screen.getByRole("table")).toBeTruthy()
  expect(screen.getByText(/^2 pods are not counted here/)).toBeTruthy()
  expect(screen.getByText(/^Only the first 5,000 pods/)).toBeTruthy()

  rerender(rollout({ pending: true }))
  expect(screen.getByText("Reading revisions…")).toBeTruthy()
})

const podsNamed = (count: number, detail: (at: number) => string) =>
  Array.from({ length: count }, (_, at) => ({
    target: { group: "", kind: "Pod", namespace: "shop", name: `web-${at}` },
    detail: detail(at),
  }))
const trouble = (
  change: Partial<ComponentProps<typeof WorkloadTroubleSection>["trouble"]>,
  rest: Partial<ComponentProps<typeof WorkloadTroubleSection>> = {},
) => (
  <WorkloadTroubleSection
    trouble={{
      kind: "StatefulSet",
      summary: "",
      shortage: { desired: 3, created: 1, unit: "created" },
      noPods: false,
      reasons: [],
      groups: [],
      ordered: true,
      noReason: false,
      ...change,
    }}
    eventsLoading={false}
    eventsError=""
    openRelated={() => null}
    {...rest}
  />
)

it("opening a reason row shows up to 20 Pod names with per-Pod texts, and pressing one opens the Pod", () => {
  const open = vi.fn()
  render(
    trouble(
      {
        groups: [
          {
            key: "g",
            summary: "CrashLoopBackOff in container app",
            health: "failing",
            detail: "",
            revision: "2",
            isNew: true,
            pods: podsNamed(22, (at) => `ran for ${at}s`),
            note: "",
          },
        ],
      },
      {
        openRelated:
          ({ name }) =>
          () =>
            open(name),
      },
    ),
  )
  expect(screen.queryByText("ran for 3s")).toBeNull()
  fireEvent.click(
    screen.getByRole("button", { name: "CrashLoopBackOff in container app" }),
  )
  expect(screen.getByText("ran for 3s")).toBeTruthy()
  expect(screen.getByText("and 2 more")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Open Pod/web-3" }))
  expect(open).toHaveBeenCalledWith("web-3")
})

it("when a re-read removes rows, Pod links or the reason button, moves focus to the panel", () => {
  const panel = (part: ReactNode) => (
    <div role="tabpanel" tabIndex={-1}>
      {part}
    </div>
  )
  const groups = (key: string, names: number) => [
    {
      key,
      summary: `reason ${key}`,
      health: "failing" as const,
      detail: "",
      revision: "",
      isNew: false,
      pods: podsNamed(names, () => ""),
      note: "",
    },
  ]
  const shown = (key: string, names: number) =>
    panel(
      trouble({ groups: groups(key, names) }, { openRelated: () => vi.fn() }),
    )
  const { rerender } = render(shown("a", 2))
  const focused = () => document.activeElement
  const target = screen.getByRole("tabpanel")
  const toggle = () => screen.getByRole("button", { name: /^reason/ })
  fireEvent.click(toggle())
  screen.getByRole("button", { name: "Open Pod/web-1" }).focus()
  // The row stays; only the Pods inside decrease
  rerender(shown("a", 1))
  expect(focused()).toBe(target)
  toggle().focus()
  rerender(shown("b", 1))
  expect(focused()).toBe(target)

  rerender(panel(rollout({ hasTrouble: true })))
  screen.getByRole("button", { name: "See why above" }).focus()
  rerender(panel(rollout({ hasTrouble: false })))
  expect(focused()).toBe(target)
})

it("Job headings and counts distinguish none created from merely too few", () => {
  const { rerender } = render(trouble({ kind: "Job", noPods: true }))
  expect(screen.getByText("Why this Job has no pods")).toBeTruthy()
  rerender(
    trouble({
      kind: "Job",
      ordered: false,
      shortage: { desired: 3, created: 1, unit: "active" },
    }),
  )
  expect(screen.getByText("Why this Job is short of pods")).toBeTruthy()
  expect(screen.getByText("3 desired, 1 active")).toBeTruthy()
})

it("distinguishes events being read, unreadable and no reason", () => {
  const { rerender } = render(trouble({}, { eventsLoading: true }))
  expect(screen.getByText("Loading events…")).toBeTruthy()
  expect(screen.getByText(/one at a time \(OrderedReady\)/)).toBeTruthy()
  rerender(trouble({}, { eventsError: "events is forbidden" }))
  expect(
    screen.getByText("Events could not be read: events is forbidden"),
  ).toBeTruthy()
  expect(screen.queryByText("No reason was reported")).toBeNull()
  rerender(trouble({ noReason: true }))
  expect(screen.getByText("No reason was reported")).toBeTruthy()
})

it("moves focus to the Rollout heading when the question bar and pause button vanish together, not if it was nowhere", () => {
  const pane = (updating: boolean, asking: boolean) => (
    <div role="dialog">
      <h2 tabIndex={-1}>web</h2>
      {asking && (
        <ConfirmationBar
          confirmation={{ question: "Pause?", cancel: "Cancel", confirm: "Go" }}
          onConfirm={() => {}}
          onCancel={() => {}}
        />
      )}
      {rollout({ action: updating && <button type="button">Pause</button> })}
    </div>
  )
  const { rerender } = render(pane(true, false))
  screen.getByRole("button", { name: "Pause" }).focus()
  rerender(pane(true, true))
  expect(document.activeElement?.textContent).toBe("Cancel")
  rerender(pane(false, false))
  expect(document.activeElement?.closest("h3")?.textContent).toContain(
    "Rollout",
  )

  rerender(pane(true, false))
  ;(document.activeElement as HTMLElement).blur()
  rerender(pane(false, false))
  expect(document.activeElement).toBe(document.body)
})
