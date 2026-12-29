import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useMapFocus } from "@/adapter/in/hooks/useMapFocus"
import type { ClusterMapData } from "@/domain/cluster-map"
import { data } from "@/domain/tests/cluster-map-data"

afterEach(cleanup)

const show = (initial: ClusterMapData | null) =>
  renderHook(
    ({ map, readAt }: { map: ClusterMapData | null; readAt: number | null }) =>
      useMapFocus({ data: map, readAt }),
    { initialProps: { map: initial, readAt: initial ? 10 : null } },
  )

it("takes the baseline only from a fully read map, keeps it across reloads, and opens the changes result when taken", () => {
  const part = data({ pending: ["Pod"] })
  const { result, rerender } = show(part)
  expect(result.current.blocked).toBe("The map has not been read yet")
  act(() => result.current.setBaseline())
  expect(result.current.baseline).toBeNull()

  const first = data({})
  rerender({ map: first, readAt: 20 })
  expect(result.current.blocked).toBeNull()
  act(() => result.current.setBaseline())
  rerender({ map: data({}), readAt: 30 })
  expect(result.current.baseline).toEqual({ data: first, at: 20 })
  expect(result.current.baseline?.data).toBe(first)
  expect(result.current.opened?.kind).toBe("changes")
})

it("changes the id on every reopen, and closes only the changes result when the baseline is cleared", () => {
  const { result } = show(data({}))
  act(() => result.current.open("node-impact"))
  const before = result.current.opened?.id
  act(() => result.current.open("node-impact"))
  expect(result.current.opened?.id).not.toBe(before)
  act(() => result.current.clearBaseline())
  expect(result.current.opened?.kind).toBe("node-impact")
  act(() => result.current.setBaseline())
  act(() => result.current.clearBaseline())
  expect(result.current.opened).toBeNull()
})
