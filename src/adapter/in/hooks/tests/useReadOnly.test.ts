import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useReadOnly } from "@/adapter/in/hooks/useReadOnly"
import { READ_ONLY, type WriteAccess } from "@/domain/write-access"

afterEach(cleanup)

type States = Record<string, WriteAccess>

const WRITABLE: WriteAccess = {
  kind: "writable",
  scope: { kind: "all" },
  until: null,
}

function fakeApi() {
  let send: (states: States) => void = () => {}
  const unwatch = vi.fn()
  // Returns the response to a toggle when the test decides.
  let finish: (error?: string) => void = () => {}
  const api = {
    watchWriteAccess: vi.fn(async (listener: (states: States) => void) => {
      send = listener
      return unwatch
    }),
    setWriteAccess: vi.fn(
      (_connectionId: string, _access: WriteAccess, _seen: WriteAccess) =>
        new Promise<void>((resolve, reject) => {
          finish = (error) => (error === undefined ? resolve() : reject(error))
        }),
    ),
  }
  return {
    api,
    unwatch,
    send: (states: States) => send(states),
    finish: (error?: string) => finish(error),
  }
}

it("returns the values arriving by subscription, and draws connections not yet in the table as read-only", async () => {
  const { api, send } = fakeApi()
  const { result } = renderHook(() => useReadOnly(api))
  await waitFor(() => expect(api.watchWriteAccess).toHaveBeenCalledTimes(1))

  expect(result.current.isReadOnly("c1")).toBe(true)
  act(() => send({ c1: WRITABLE, c2: READ_ONLY }))
  expect(result.current.isReadOnly("c1")).toBe(false)
  expect(result.current.isReadOnly("c2")).toBe(true)
  expect(result.current.isReadOnly("c3")).toBe(true)
  expect(result.current.watchError).toBe("")
})

it("only asks the port to toggle, changes no value until it arrives, and does not ask twice while asking", async () => {
  const { api, send, finish } = fakeApi()
  const { result } = renderHook(() => useReadOnly(api))
  await waitFor(() => expect(api.watchWriteAccess).toHaveBeenCalledTimes(1))
  act(() => send({ c1: READ_ONLY }))

  let request: Promise<void> = Promise.resolve()
  act(() => {
    request = result.current.set("c1", WRITABLE)
  })
  expect(api.setWriteAccess).toHaveBeenCalledWith(
    "c1",
    WRITABLE,
    // Attaches the value that was being drawn.
    READ_ONLY,
  )
  expect(result.current.isReadOnly("c1")).toBe(true)
  expect(result.current.isPending("c1")).toBe(true)
  expect(result.current.isPending("c2")).toBe(false)
  // A double click does not request the opposite direction.
  act(() => void result.current.set("c1", READ_ONLY))
  expect(api.setWriteAccess).toHaveBeenCalledTimes(1)

  act(() => send({ c1: WRITABLE }))
  await act(async () => {
    finish()
    await request
  })
  expect(result.current.isReadOnly("c1")).toBe(false)
  expect(result.current.isPending("c1")).toBe(false)
})

it("removes the in-progress mark once the request finishes, even if changing to the same value delivers no table", async () => {
  const { api, send, finish } = fakeApi()
  const { result } = renderHook(() => useReadOnly(api))
  await waitFor(() => expect(api.watchWriteAccess).toHaveBeenCalledTimes(1))
  act(() => send({ c1: READ_ONLY }))

  let request: Promise<void> = Promise.resolve()
  act(() => {
    request = result.current.set("c1", READ_ONLY)
  })
  await act(async () => {
    finish()
    await request
  })
  expect(result.current.isPending("c1")).toBe(false)
  expect(result.current.isReadOnly("c1")).toBe(true)
})

it("returns the failure reason per connection with the value unchanged, and clears it on the next request", async () => {
  const { api, send, finish } = fakeApi()
  const { result } = renderHook(() => useReadOnly(api))
  await waitFor(() => expect(api.watchWriteAccess).toHaveBeenCalledTimes(1))
  act(() => send({ c1: READ_ONLY }))

  let request: Promise<void> = Promise.resolve()
  act(() => {
    request = result.current.set("c1", WRITABLE)
  })
  await act(async () => {
    finish("connection not found; reopen the tab")
    await request
  })
  expect(result.current.errorOf("c1")).toBe(
    "connection not found; reopen the tab",
  )
  expect(result.current.errorOf("c2")).toBe("")
  expect(result.current.isReadOnly("c1")).toBe(true)
  expect(result.current.isPending("c1")).toBe(false)

  act(() => void result.current.set("c1", WRITABLE))
  expect(result.current.errorOf("c1")).toBe("")
})

it("returns the reason and draws all connections as read-only when the subscription cannot be started", async () => {
  const api = {
    watchWriteAccess: vi.fn(async () => {
      throw new Error("channel closed")
    }),
    setWriteAccess: vi.fn(async () => {}),
  }
  const { result } = renderHook(() => useReadOnly(api))

  await waitFor(() => expect(result.current.watchError).toBe("channel closed"))
  expect(result.current.isReadOnly("c1")).toBe(true)
})

it("unsubscribes on unmount, and discards tables arriving after stopping", async () => {
  const { api, send, unwatch } = fakeApi()
  const { result, unmount } = renderHook(() => useReadOnly(api))
  await waitFor(() => expect(api.watchWriteAccess).toHaveBeenCalledTimes(1))
  act(() => send({ c1: WRITABLE }))

  unmount()
  await waitFor(() => expect(unwatch).toHaveBeenCalledTimes(1))
  send({ c1: READ_ONLY })
  expect(result.current.isReadOnly("c1")).toBe(false)
})
