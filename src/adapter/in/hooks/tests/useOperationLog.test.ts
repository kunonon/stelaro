import { act, renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { useOperationLog } from "@/adapter/in/hooks/useOperationLog"
import type { Operation } from "@/domain/operation"

const operation = (id: number, extra: Partial<Operation> = {}): Operation => ({
  id,
  kind: "api",
  context: "dev",
  action: "GET",
  target: "https://k3s:6443/version",
  startedAt: 0,
  durationMs: null,
  status: null,
  bytes: null,
  error: null,
  cancelled: false,
  expected: null,
  warnings: [],
  stream: false,
  connectionId: "c1",
  purpose: null,
  request: null,
  batch: null,
  auditId: null,
  answeredAt: null,
  unsent: false,
  ...extra,
})

it("gathers arriving records by ID, and unsubscribes when unmounted", async () => {
  let send: (operations: Operation[]) => void = () => {}
  const unwatch = vi.fn()
  const api = {
    watchOperations: vi.fn(async (listener: (o: Operation[]) => void) => {
      send = listener
      return unwatch
    }),
  }
  const { result, unmount } = renderHook(() => useOperationLog(api))
  await waitFor(() => expect(api.watchOperations).toHaveBeenCalled())

  // Remaining records arrive together, then are updated one at a time.
  act(() => send([operation(1), operation(2)]))
  act(() => send([operation(1, { status: 200, durationMs: 5 })]))
  expect(
    result.current.operations.map(({ id, status }) => [id, status]),
  ).toEqual([
    [1, 200],
    [2, null],
  ])

  unmount()
  await waitFor(() => expect(unwatch).toHaveBeenCalled())
})

it("discards records arriving from the previous subscription after resubscribing", async () => {
  const senders: ((operations: Operation[]) => void)[] = []
  const watch = async (listener: (o: Operation[]) => void) => {
    senders.push(listener)
    return () => {}
  }
  const { result, rerender } = renderHook(({ api }) => useOperationLog(api), {
    initialProps: { api: { watchOperations: watch } },
  })
  await waitFor(() => expect(senders).toHaveLength(1))
  act(() => senders[0]([operation(1)]))

  // When the port changes, subscribes again.
  rerender({ api: { watchOperations: watch } })
  await waitFor(() => expect(senders).toHaveLength(2))
  act(() => senders[0]([operation(2)]))
  act(() => senders[1]([operation(3)]))
  expect(result.current.operations.map(({ id }) => id)).toEqual([1, 3])
})

it("keeps the reason when the subscription cannot be started", async () => {
  const api = {
    watchOperations: vi.fn(async () => {
      throw "ipc unavailable"
    }),
  }
  const { result } = renderHook(() => useOperationLog(api))
  await waitFor(() => expect(result.current.error).toBe("ipc unavailable"))
})

it("unsubscribes right after the subscription is established when unmounted before that", async () => {
  let established: (unwatch: () => void) => void = () => {}
  let send: (operations: Operation[]) => void = () => {}
  const unwatch = vi.fn()
  const api = {
    watchOperations: vi.fn((listener: (o: Operation[]) => void) => {
      send = listener
      return new Promise<() => void>((resolve) => {
        established = resolve
      })
    }),
  }
  const { unmount } = renderHook(() => useOperationLog(api))

  unmount()
  act(() => send([operation(1)]))
  expect(unwatch).not.toHaveBeenCalled()
  await act(async () => established(unwatch))

  expect(unwatch).toHaveBeenCalledTimes(1)
})
