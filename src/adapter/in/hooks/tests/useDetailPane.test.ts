import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { siblingsOf, useDetailPane } from "@/adapter/in/hooks/useDetailPane"
import { NODE_KIND, POD_KIND, type ResourceRef } from "@/domain/resource"

afterEach(cleanup)

const POD: ResourceRef = { kind: POD_KIND, namespace: "shop", name: "web-1" }
const NODE: ResourceRef = { kind: NODE_KIND, namespace: null, name: "n1" }

it("changes the content number on each follow, not on reopening the same resource or stepping", () => {
  const { result } = renderHook(() => useDetailPane())
  expect(result.current.shown).toBeNull()
  act(() => result.current.start(POD))
  const first = result.current.shown?.pane
  expect(result.current.shown?.moved).toBe(false)
  act(() => result.current.start({ ...POD }, undefined, { tab: "yaml" }))
  expect(result.current.shown?.pane).toBe(first)
  // A followed destination is recreated even for the same resource
  act(() => result.current.push({ target: POD }))
  expect(result.current.shown?.pane).not.toBe(first)
  expect(result.current.shown?.moved).toBe(true)

  const siblings = { refs: [NODE, POD], at: 0 }
  act(() => result.current.start(NODE, undefined, { siblings }))
  const listed = result.current.shown?.pane
  act(() => result.current.step(1, "events", "next"))
  expect(result.current.shown).toEqual({
    entry: {
      target: POD,
      tab: "events",
      focus: "next",
      siblings: { refs: siblings.refs, at: 1 },
    },
    pane: listed,
    moved: false,
  })
  // Does not move at the ends
  act(() => result.current.step(1, "events", "next"))
  expect(result.current.shown?.entry.target).toBe(POD)
})

it("going back restores the previous number, without carrying the reference uid and work screen", () => {
  const { result } = renderHook(() => useDetailPane())
  act(() => result.current.start(POD))
  const pane = result.current.shown?.pane ?? 0
  const place = { section: "pods", offset: 4 }
  act(() =>
    result.current.push({ target: NODE, expected: { uid: "u", from: "x" } }),
  )
  act(() => result.current.restore({ target: POD, tab: "events", place }, pane))
  expect(result.current.shown).toEqual({
    entry: { target: POD, tab: "events", place, returned: true },
    pane,
    moved: true,
  })
})

it("switching tabs keeps the target object and does not repeat once-on-open actions", () => {
  const { result } = renderHook(() => useDetailPane())
  act(() =>
    result.current.start(POD, undefined, {
      work: "forbidden",
      forbidden: { text: "x" },
    }),
  )
  act(() => result.current.showTab("logs"))
  const entry = result.current.shown?.entry
  expect(entry?.target).toBe(POD)
  expect(entry).toMatchObject({ tab: "logs" })
  expect(entry?.work).toBeUndefined()
  expect(entry?.forbidden).toBeUndefined()
})

it("after closing, keeps it until the close finishes, and a push meanwhile does not reopen", () => {
  const { result } = renderHook(() => useDetailPane())
  act(() => result.current.start(POD))
  act(() => result.current.close())
  expect(result.current.open).toBe(false)
  expect(result.current.shown?.entry.target).toBe(POD)
  act(() => result.current.push({ target: NODE }))
  expect(result.current.open).toBe(false)
  act(() => result.current.onClosed())
  expect(result.current.shown).toBeNull()
})

it("the Events owned-objects choice survives following and going back, and resets on reopen", () => {
  const { result } = renderHook(() => useDetailPane())
  act(() => result.current.start(POD))
  act(() => result.current.setOwnedEvents(false))
  act(() => result.current.push({ target: NODE }))
  act(() => result.current.restore({ target: POD }, 1))
  expect(result.current.ownedEvents).toBe(false)
  act(() => result.current.close())
  act(() => result.current.start(POD))
  expect(result.current.ownedEvents).toBe(true)
})

it("when the source list changes, updates count, position and neighbours without rebuilding entry", () => {
  const { result } = renderHook(() => useDetailPane())
  const pod = (name: string): ResourceRef => ({ ...POD, name })
  const [a, b, c, d] = ["a", "b", "c", "d"].map(pod)
  const shown = () => {
    const { shown } = result.current
    const siblings = shown && siblingsOf(shown)
    return {
      target: shown?.entry.target.name,
      names: siblings?.refs.map(({ name }) => name).join(""),
      at: siblings?.at,
      missing: siblings?.missing,
    }
  }
  act(() =>
    result.current.start(b, undefined, {
      siblings: { refs: [a, b, c], at: 1, from: "list" },
    }),
  )
  const { shown: before } = result.current
  // If unchanged, do not redraw
  act(() =>
    result.current.relist("list", [pod("a"), pod("b"), pod("c")], POD_KIND),
  )
  expect(result.current.shown).toBe(before)
  // Not aligned to another list or another kind's list
  act(() => result.current.relist("search", [b]))
  act(() => result.current.relist("list", [NODE], NODE_KIND))
  act(() => result.current.relist("list", [], NODE_KIND))
  expect(result.current.shown).toBe(before)

  act(() => result.current.relist("list", [b, c, d]))
  expect(result.current.shown?.entry).toBe(before?.entry)
  expect(shown()).toEqual({
    target: "b",
    names: "bcd",
    at: 0,
    missing: undefined,
  })
  // Even if the current resource disappears, can step back and forth from the original position
  act(() => result.current.step(1, "overview", "next"))
  act(() => result.current.relist("list", [b, d]))
  expect(shown()).toEqual({ target: "c", names: "bcd", at: 1, missing: true })
  act(() => result.current.step(1, "overview", "next"))
  act(() => result.current.relist("list", [b, d]))
  expect(shown()).toEqual({
    target: "d",
    names: "bd",
    at: 1,
    missing: undefined,
  })
})
