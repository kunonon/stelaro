import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  TYPED_DELAY_MS,
  usePlaceHistory,
} from "@/adapter/in/hooks/usePlaceHistory"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const at = (search: string, view: "list" | "map" = "list") => ({
  place: { view, search, kind: null, detail: null },
  pane: 0,
})

function renderHistory() {
  const rendered = renderHook(
    ({ now, settled }) => usePlaceHistory(now, settled),
    { initialProps: { now: at("kind=Pod"), settled: true } },
  )
  const { result, rerender } = rendered
  return {
    result,
    show: (search: string, settled = true, view?: "map") =>
      rerender({ now: at(search, view), settled }),
    type: (search: string, settled = true) => {
      act(() => result.current.onTyped(search))
      rerender({ now: at(search), settled })
    },
    searches: () =>
      result.current.history.visits.map(({ place }) => place.search),
  }
}

it("adds a search changed by selection right away, and a typed search only once typing stops", () => {
  const { result, show, type, searches } = renderHistory()
  show("kind=Node")
  expect(searches()).toEqual(["kind=Pod", "kind=Node"])
  type("w")
  act(() => vi.advanceTimersByTime(TYPED_DELAY_MS - 1))
  type("we")
  expect(result.current.pending).toBe(true)
  act(() => vi.advanceTimersByTime(TYPED_DELAY_MS - 1))
  type("web")
  act(() => vi.advanceTimersByTime(TYPED_DELAY_MS))
  expect(searches()).toEqual(["kind=Pod", "kind=Node", "web"])
  expect(result.current.pending).toBe(false)
})

it("does not add until results catch up, even if typing stops", () => {
  const { show, type, searches } = renderHistory()
  type("web", false)
  act(() => vi.advanceTimersByTime(TYPED_DELAY_MS * 5))
  expect(searches()).toEqual(["kind=Pod"])
  show("web")
  act(() => vi.advanceTimersByTime(TYPED_DELAY_MS))
  expect(searches()).toEqual(["kind=Pod", "web"])
})

it("keeps a typed search that produced results even when moving to another screen before it is added", () => {
  const { result, show, type, searches } = renderHistory()
  type("web")
  show("web", true, "map")
  expect(searches()).toEqual(["kind=Pod", "web", "web"])
  expect(result.current.history.visits[2].place.view).toBe("map")
})
