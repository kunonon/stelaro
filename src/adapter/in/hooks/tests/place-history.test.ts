import { expect, it } from "vitest"
import type { Place } from "@/adapter/in/hooks/place"
import {
  firstPane,
  forgetPane,
  HISTORY_LIMIT,
  type PlaceHistory,
  previousPane,
  recordVisit,
  type Visit,
} from "@/adapter/in/hooks/place-history"
import type { DetailTab } from "@/adapter/in/hooks/useDetailSections"
import { POD_KIND } from "@/domain/resource"

const list = (search: string | null, view: Place["view"] = "list"): Visit => ({
  place: { view, search, kind: null, detail: null },
  pane: 0,
})
const pod = (
  name: string,
  pane: number,
  tab?: DetailTab,
  search = "kind=Pod",
): Visit => ({
  place: {
    ...list(search).place,
    detail: { target: { kind: POD_KIND, namespace: "shop", name }, tab },
  },
  pane,
})
const from = (...visits: Visit[]): PlaceHistory =>
  visits.reduce((history, visit) => recordVisit(history, visit, null), {
    visits: [visits[0]],
    at: 0,
  } as PlaceHistory)
const names = ({ visits }: PlaceHistory) =>
  visits.map(({ place: { view, search, detail } }) =>
    detail
      ? `${detail.target.name}/${detail.tab ?? "overview"}`
      : view === "list"
        ? search
        : view,
  )

it("adds on every place change, but not for the same place or a whitespace-only difference", () => {
  const history = from(
    list("kind=Pod "),
    list("kind=Pod"),
    pod("a", 1),
    pod("a", 1, "overview"),
    pod("a", 1, "logs"),
    list("kind=Pod", "map"),
  )
  expect(names(history)).toEqual(["kind=Pod ", "a/overview", "a/logs", "map"])
  expect(history.at).toBe(3)
})

it("moving to another place after going back discards the forward side", () => {
  const history = from(list("x"), pod("a", 1), pod("b", 2))
  const moved = recordVisit({ ...history, at: 1 }, pod("c", 3), null)
  expect(names(moved)).toEqual(["x", "a/overview", "c/overview"])
  expect(moved.at).toBe(2)
})

it("consecutive steps to adjacent rows merge into the one opened entry", () => {
  const history = from(list("x"), pod("a", 1), pod("b", 1), pod("c", 1))
  expect(names(history)).toEqual(["x", "c/overview"])
  // A destination followed after stepping is a separate entry
  expect(names(recordVisit(history, pod("c", 2), null))).toEqual([
    "x",
    "c/overview",
    "c/overview",
  ])
})

it("a row opened right after typing is added together with that search", () => {
  const typed = list("web").place
  const history = recordVisit(from(list("x")), pod("a", 1, undefined, "web"), {
    ...typed,
  })
  expect(names(history)).toEqual(["x", "web", "a/overview"])
})

it("a search with unstorable characters is not added as a list place; only the opened row is added", () => {
  const history = from(list("x"), list(null))
  expect(history.visits).toHaveLength(1)
  const opened = recordVisit(
    history,
    { ...pod("a", 1), place: { ...pod("a", 1).place, search: null } },
    null,
  )
  expect(opened.visits[1].place.search).toBeNull()
})

it("the pane's Back points to the last other resource place while followed without closing", () => {
  const history = from(
    list("x"),
    pod("a", 1),
    pod("a", 1, "logs"),
    pod("b", 2),
    pod("b", 2, "yaml"),
  )
  expect(previousPane(history)).toBe(2)
  expect(firstPane(history)).toBe(1)
  expect(previousPane({ ...history, at: 2 })).toBeNull()
  // A destination opened after closing does not point to the previously open resource
  expect(previousPane(from(pod("a", 1), list("x"), pod("b", 2)))).toBeNull()
})

it("replaces places of vanished resources with the list and merges places that became consecutive duplicates", () => {
  const history = from(
    list("x"),
    pod("a", 1, undefined, "x"),
    pod("a", 1, "logs", "x"),
    list("x"),
    list("y"),
  )
  const left = forgetPane({ ...history, at: 2 }, 1)
  expect(names(left)).toEqual(["x", "y"])
  expect(left.at).toBe(0)
})

it("discards the oldest places beyond the set number", () => {
  const history = from(
    ...Array.from({ length: HISTORY_LIMIT + 5 }, (_, at) => list(`${at}`)),
  )
  expect(history.visits).toHaveLength(HISTORY_LIMIT)
  expect(names(history)[0]).toBe("5")
  expect(history.at).toBe(HISTORY_LIMIT - 1)
})
