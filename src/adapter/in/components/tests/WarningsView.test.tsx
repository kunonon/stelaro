import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { WarningsView } from "@/adapter/in/components/list-views/WarningsView"
import type { WarningsSection } from "@/adapter/in/hooks/useWarningsView"

afterEach(cleanup)

const EMPTY: WarningsSection = {
  label: "Warnings by reason",
  disabled: null,
  refresh: () => {},
  groups: [],
  total: 0,
  truncated: false,
  gaps: [],
  readAt: 0,
  error: "",
  names: null,
  namesLoading: false,
  namesNotes: [],
  onDetail: () => {},
  openRelated: () => null,
}
const draw = (view: Partial<WarningsSection>) =>
  render(<WarningsView {...EMPTY} {...view} />)

it("the zero-result text distinguishes a search filter from no items, and is hidden when cut off at the limit", () => {
  draw({})
  expect(screen.getByText("No warning events")).toBeTruthy()
  cleanup()
  draw({ total: 3 })
  expect(screen.getByText("No warning events match the search")).toBeTruthy()
  cleanup()
  draw({ total: 3, truncated: true })
  expect(screen.queryByText(/^No warning events/)).toBeNull()
  expect(screen.getByText(/^Only the first 5,000 warning events/)).toBeTruthy()
})

it("when there are more than 20 targets, the rest can be expanded and collapsed again", () => {
  const tally = { count: 1, last: null }
  const objects = Array.from({ length: 21 }, (_, at) => ({
    ...tally,
    group: "",
    kind: "Pod",
    namespace: "shop",
    name: `web-${at}`,
    uid: `u-${at}`,
  }))
  draw({
    total: 21,
    groups: [
      {
        ...tally,
        key: "BackOff",
        reason: "BackOff",
        group: "",
        kind: "Pod",
        objects: 21,
        messages: [{ ...tally, message: "Back-off", objects }],
      },
    ],
  })
  fireEvent.click(screen.getByRole("button", { name: "BackOff" }))
  expect(screen.queryByText(/web-20/)).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Show all 21" }))
  expect(screen.getByText(/web-20/)).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Show first 20" }))
  expect(screen.queryByText(/web-20/)).toBeNull()
})

it("shows that it is reading while the workload name of an opened row is being read", () => {
  const group = {
    key: "g",
    group: "",
    reason: "BackOff",
    kind: "Pod",
    count: 1,
    last: null,
    objects: 1,
    messages: [
      {
        message: "restarting",
        count: 1,
        last: null,
        objects: [
          {
            group: "",
            kind: "Pod",
            namespace: "shop",
            name: "web",
            uid: "u",
            count: 1,
            last: null,
          },
        ],
      },
    ],
  }
  const page = (namesLoading: boolean) => (
    <WarningsView {...EMPTY} groups={[group]} namesLoading={namesLoading} />
  )
  const { rerender } = render(page(true))
  expect(screen.queryByText("Reading workload names…")).toBeNull()
  fireEvent.click(screen.getAllByRole("button", { expanded: false })[0])
  expect(screen.getByText("Reading workload names…")).toBeTruthy()
  rerender(page(false))
  expect(screen.queryByText("Reading workload names…")).toBeNull()
})
