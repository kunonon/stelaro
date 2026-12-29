import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useLeader } from "@/adapter/in/hooks/useLeader"

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const row = (name: string, object: unknown) => ({
  key: name,
  name,
  namespace: "shop",
  cells: [],
  object,
})
const tableOf = (rows: unknown[]) => ({ columns: [], rows, truncated: false })

// Returns renewTimes one at a time from the front on each Lease read (the last value once
// exhausted).
function show(renewTimes: string[], first = "web-0_a1") {
  const lease = { holder: first }
  const readObjects = vi.fn(async () => {
    const renewTime = renewTimes.length > 1 ? renewTimes.shift() : renewTimes[0]
    return {
      kind: "read",
      readAt: Date.now(),
      table: tableOf([
        row("web-controller", {
          spec: {
            holderIdentity: lease.holder,
            leaseTransitions: 3,
            renewTime,
          },
        }),
      ]),
    }
  })
  const context = {
    api: { readObjects },
    connectionId: "c1",
    target: {
      kind: { group: "apps", version: "v1", kind: "Deployment" },
      namespace: "shop",
      name: "web",
    },
    object: { apiVersion: "apps/v1", kind: "Deployment" },
    podTable: tableOf([row("web-0", {})]),
    tab: "overview",
    visible: true,
    reconnects: 0,
    refusals: new Map(),
    brief: (reason: string) => reason,
  } as unknown as DetailContext
  return { lease, readObjects, ...renderHook(() => useLeader(context)) }
}

// renewTime is set far from the local time so that a skewed clock does not cause mistakes.
it.each([
  ["advanced", ["2001-01-01T00:00:00Z", "2001-01-01T00:00:10Z"], "renewing"],
  [
    "did not advance",
    ["2099-01-01T00:00:00Z", "2099-01-01T00:00:00Z"],
    "no renewal seen between two reads",
  ],
])(
  "reads only twice, 10 seconds apart, and shows that renewTime %s",
  async (_, renewTimes, shown) => {
    const { result, readObjects } = show(renewTimes)
    await waitFor(() =>
      expect(result.current?.lines).toEqual([
        "web-0 (Lease web-controller), 3 leader changes",
      ]),
    )
    expect(readObjects).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(10_500))
    expect(result.current?.lines).toEqual([
      `web-0 (Lease web-controller), 3 leader changes, ${shown}`,
    ])
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(readObjects).toHaveBeenCalledTimes(2)
  },
)

it("shows nothing and does not read a second time when no Lease is held by the Pods under it", async () => {
  const { result, readObjects } = show(["2001-01-01T00:00:00Z"], "other-0_a1")
  await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(1))
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(readObjects).toHaveBeenCalledTimes(1)
  expect(result.current?.lines).toEqual([])
})

it("makes the leader appear on a re-read with Refresh even if there was none yet", async () => {
  const { lease, result, readObjects } = show(["2001-01-01T00:00:00Z"], "")
  await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(1))
  expect(result.current?.lines).toEqual([])
  lease.holder = "web-0_a1"
  act(() => result.current?.refresh())
  await waitFor(() =>
    expect(result.current?.lines).toEqual([
      "web-0 (Lease web-controller), 3 leader changes",
    ]),
  )
})

it("does not resend on a connection refused with 403, on Refresh or on opening another workload", async () => {
  const readObjects = vi.fn(async () => ({
    kind: "refused",
    code: 403,
    error: "leases is forbidden",
    retryable: false,
  }))
  const refusals = new Map<string, string>()
  const open = (name: string) =>
    renderHook(() =>
      useLeader({
        api: { readObjects },
        connectionId: "c1",
        target: { namespace: "shop", name },
        object: { apiVersion: "apps/v1", kind: "Deployment" },
        podTable: tableOf([row(`${name}-0`, {})]),
        tab: "overview",
        visible: true,
        reconnects: 0,
        refusals,
        brief: (reason: string) => reason,
      } as unknown as DetailContext),
    )
  const first = open("web")
  await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(1))
  await act(async () => {})
  // Refresh in another section empties refusals.
  refusals.clear()
  await act(async () => first.result.current?.refresh())
  const second = open("api")
  await act(async () => {})
  expect(second.result.current).toMatchObject({ lines: [], error: "" })
  expect(readObjects).toHaveBeenCalledTimes(1)
})

it("passes the reason when reading fails for a reason other than 403, and clears it once Refresh succeeds", async () => {
  const { result, readObjects } = show(["2001-01-01T00:00:00Z"])
  await waitFor(() => expect(result.current?.lines).toHaveLength(1))
  readObjects.mockResolvedValueOnce({
    kind: "refused",
    code: 503,
    error: "service unavailable",
    retryable: true,
  } as never)
  await act(async () => result.current?.refresh())
  // Keeps what was read before.
  expect(result.current).toMatchObject({
    lines: [expect.stringContaining("web-0")],
    error: "service unavailable",
  })
  await act(async () => result.current?.refresh())
  expect(result.current?.error).toBe("")
})
