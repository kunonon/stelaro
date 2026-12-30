import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useNodeZones } from "@/adapter/in/hooks/useNodeZones"
import type { ClusterApi } from "@/port/cluster-api"

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

type Outcome = Awaited<ReturnType<ClusterApi["readObjects"]>>
const read = (zones: string[]): Outcome => ({
  kind: "read",
  readAt: 1,
  table: {
    columns: [],
    truncated: false,
    rows: zones.map((zone, at) => ({
      key: `n${at}`,
      name: `n${at}`,
      namespace: null,
      cells: [],
      object: { metadata: { labels: { "topology.kubernetes.io/zone": zone } } },
    })),
  },
})
const refused = (code: number, retryable: boolean): Outcome => ({
  kind: "refused",
  code,
  error: `failed with ${code}`,
  retryable,
})

function show(
  outcome: Outcome,
  initial = { wanted: true, active: true, reconnects: 0 },
) {
  const readObjects = vi.fn<ClusterApi["readObjects"]>(async () => outcome)
  const refusals = new Map<string, string>()
  const brief = (reason: string) => reason
  const view = renderHook(
    (props: typeof initial) =>
      useNodeZones({ readObjects }, "c1", { ...props, refusals, brief }),
    { initialProps: initial },
  )
  return { ...view, readObjects }
}

it("reads only the zone labels every 60 seconds only while used, and keeps what was learned after stopping", async () => {
  const off = { wanted: false, active: true, reconnects: 0 }
  const { result, rerender, readObjects } = show(read(["a", "b"]), off)
  expect(result.current.state).toBeNull()
  expect(readObjects).not.toHaveBeenCalled()

  rerender({ ...off, wanted: true })
  expect(result.current.state).toEqual({ kind: "reading" })
  await waitFor(() => expect(result.current.state?.kind).toBe("read"))
  expect(readObjects.mock.calls[0]).toEqual([
    "c1",
    expect.objectContaining({ kind: "Node" }),
    { fields: ["metadata/labels/topology.kubernetes.io~1zone"] },
  ])
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(readObjects).toHaveBeenCalledTimes(2)

  // Does not read while hidden or unused.
  rerender({ ...off, wanted: true, active: false })
  await act(() => vi.advanceTimersByTimeAsync(120_000))
  rerender(off)
  await act(() => vi.advanceTimersByTimeAsync(120_000))
  expect(readObjects).toHaveBeenCalledTimes(2)
  expect(result.current.state?.kind).toBe("read")
})

it("does not read on reuse without permission, and reads again on Refresh or reconnect", async () => {
  const on = { wanted: true, active: true, reconnects: 0 }
  const { result, rerender, readObjects } = show(refused(403, false), on)
  await waitFor(() =>
    expect(result.current.state).toEqual({
      kind: "unread",
      reason: "failed with 403",
    }),
  )
  rerender({ ...on, wanted: false })
  rerender(on)
  await act(() => vi.advanceTimersByTimeAsync(180_000))
  expect(readObjects).toHaveBeenCalledTimes(1)

  // A Refresh while unused does not read; it only forgets the reason (so it can be selected again).
  rerender({ ...on, wanted: false })
  act(() => result.current.refresh())
  expect(result.current.state).toBeNull()
  expect(readObjects).toHaveBeenCalledTimes(1)
  rerender(on)
  await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(2))
  rerender({ ...on, reconnects: 1 })
  await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(3))
})

it("keeps using the previously read zones on a temporary failure", async () => {
  const { result, readObjects } = show(read(["a", "b"]))
  await waitFor(() => expect(result.current.state?.kind).toBe("read"))
  readObjects.mockResolvedValue(refused(429, true))
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(readObjects).toHaveBeenCalledTimes(2)
  expect(result.current.state?.kind).toBe("read")
})
