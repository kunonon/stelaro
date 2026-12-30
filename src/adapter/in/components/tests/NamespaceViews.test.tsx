import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, expect, it } from "vitest"
import { RequestsView } from "@/adapter/in/components/list-views/RequestsView"
import { NamespaceRemainsSection } from "@/adapter/in/components/overview/NamespaceRemainsSection"
import { RecentWrites } from "@/adapter/in/components/RecentWrites"
import type { NamespaceRemainsValue } from "@/adapter/in/hooks/useNamespaceRemains"
import type { RecentWritesValue } from "@/adapter/in/hooks/useRecentWrites"

afterEach(cleanup)

const WRITES: RecentWritesValue = {
  namespace: "shop",
  period: "day",
  setPeriod: () => {},
  rows: [],
  found: 0,
  untimed: 0,
  failures: [],
  capped: [],
  done: 3,
  total: 3,
  reading: false,
  complete: true,
  readAt: 1,
  kindsError: "",
  failedGroups: [],
  includeSecrets: null,
  refresh: () => {},
}
const drawWrites = (view: Partial<RecentWritesValue>) => {
  cleanup()
  render(<RecentWrites {...WRITES} {...view} openRelated={() => null} />)
}

it("asserts there are no Recent writes only when every kind could be read", () => {
  const none = () =>
    screen.queryByText(/^No writes in this period/)?.textContent
  drawWrites({})
  expect(none()).toBe("No writes in this period")
  drawWrites({ capped: ["Pods"] })
  expect(none()).toBe("No writes in this period in what was read")
  const failures = [{ reason: "Unauthorized", labels: ["Pods", "Jobs"] }]
  drawWrites({ failures })
  expect(none()).toBe("No writes in this period in what was read")
  expect(
    screen.getByText("Could not read Pods, Jobs: Unauthorized"),
  ).toBeTruthy()
  // Nothing has been read.
  drawWrites({ failures, readAt: null })
  expect(none()).toBeUndefined()
  // While waiting for the kind list, and when it could not be read.
  const unread = { done: 0, total: 0, complete: false, readAt: null }
  drawWrites({ ...unread, reading: true })
  expect(none()).toBeUndefined()
  expect(screen.getByRole("status")).toBeTruthy()
  drawWrites({ ...unread, kindsError: "refused" })
  expect(none()).toBeUndefined()
  expect(screen.getByRole("alert")).toBeTruthy()
})

it("does not announce progress counts", () => {
  drawWrites({ reading: true, complete: false, done: 1 })
  expect(screen.getByRole("status").textContent).toBe("Reading kinds…")
  expect(screen.getByText("1 of 3").getAttribute("aria-hidden")).toBe("true")
})

it("moves focus to the panel when Include Secrets is removed", () => {
  const draw = (includeSecrets: (() => void) | null) => (
    <div role="tabpanel" tabIndex={-1}>
      <RecentWrites
        {...WRITES}
        includeSecrets={includeSecrets}
        openRelated={() => null}
      />
    </div>
  )
  const { rerender } = render(draw(() => {}))
  screen.getByRole("button", { name: "Include Secrets" }).focus()
  rerender(draw(null))
  expect(document.activeElement).toBe(screen.getByRole("tabpanel"))
})

const REMAINS: NamespaceRemainsValue = {
  namespace: "shop",
  reported: true,
  messages: [],
  kinds: [],
  reading: false,
  readAt: null,
  includeSecrets: null,
  kindsUnread: false,
  kindsError: "",
  refresh: () => {},
}

it("the left-behind section says that there is nothing in the report and why the kind list cannot be read", () => {
  render(<NamespaceRemainsSection {...REMAINS} openRelated={() => null} />)
  expect(screen.getByText("Nothing is reported as remaining.")).toBeTruthy()
  cleanup()
  const kinds = [
    {
      resource: "widgets",
      group: "example.com",
      count: 1,
      kind: undefined,
      id: "widgets.example.com",
      secret: false,
      result: null,
    },
  ]
  render(
    <NamespaceRemainsSection
      {...REMAINS}
      kinds={kinds}
      kindsUnread
      kindsError="refused"
      openRelated={() => null}
    />,
  )
  expect(
    screen.getByText("Could not read the kinds of this cluster: refused"),
  ).toBeTruthy()
  expect(screen.queryByText(/^Waiting for the kinds/)).toBeNull()
})

const totals = (name: string, pods: number, unused: number) => ({
  key: name,
  workload: { key: name, name, namespace: "shop", cells: [name], object: {} },
  container: "app",
  pods,
  measured: pods,
  requests: null,
  limits: null,
  maxUsage: 1,
  maxShare: null,
  unused,
})
const REQUESTS: ComponentProps<typeof RequestsView> = {
  aboutUsage: () => ({ label: "Why?", onSelect: () => {} }),
  usageNote: null,
  label: "Requests",
  rows: [totals("a", 1, 9), totals("b", 2, 5)],
  measuredAt: null,
  hasUsage: true,
  loading: false,
  readAt: 1,
  error: "",
  notes: [],
  resource: "cpu",
  setResource: () => {},
  sort: "unused",
  setSort: () => {},
  kindLabel: "Deployment",
  openRelated: () => null,
  refresh: () => {},
}

it("Requests shows the read time, and changing Order clears the heading sort", () => {
  const names = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.textContent?.[0])
  const { rerender } = render(<RequestsView {...REQUESTS} />)
  expect(screen.getByText(/^As of /)).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Pods" }))
  fireEvent.click(screen.getByRole("button", { name: "Pods" }))
  expect(names()).toEqual(["b", "a"])
  rerender(<RequestsView {...REQUESTS} sort="limits" />)
  expect(names()).toEqual(["a", "b"])
})
