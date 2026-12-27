import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useConsoleWindowSync } from "@/adapter/in/hooks/useConsoleWindowSync"

afterEach(() => {
  vi.useRealTimers()
})

// A fake port that records sent values and completes receipt by hand
function fakeDesktop(can: () => Promise<boolean> = async () => true) {
  const sent: boolean[] = []
  const pending: { resolve: () => void; reject: (cause: unknown) => void }[] =
    []
  const desktop = {
    canHideConsoleWindows: vi.fn(can),
    setHideConsoleWindows: (hide: boolean) =>
      new Promise<void>((resolve, reject) => {
        sent.push(hide)
        pending.push({ resolve, reject })
      }),
  }
  return { desktop, sent, pending }
}

it("asks once whether it can hide, and is checking while asking", async () => {
  const { desktop } = fakeDesktop()
  const { result, rerender } = renderHook(() =>
    useConsoleWindowSync(desktop, false),
  )

  expect(result.current.capability).toEqual({ status: "checking" })
  await waitFor(() =>
    expect(result.current.capability).toEqual({ status: "available" }),
  )
  rerender()
  expect(desktop.canHideConsoleWindows).toHaveBeenCalledTimes(1)
})

it("unavailable on an OS that cannot hide, and failed with a reason when asking fails", async () => {
  const unavailable = renderHook(() =>
    useConsoleWindowSync(fakeDesktop(async () => false).desktop, false),
  )
  await waitFor(() =>
    expect(unavailable.result.current.capability).toEqual({
      status: "unavailable",
    }),
  )

  const failed = renderHook(() =>
    useConsoleWindowSync(
      fakeDesktop(async () => {
        throw new Error("ipc down")
      }).desktop,
      false,
    ),
  )
  await waitFor(() =>
    expect(failed.result.current.capability).toEqual({
      status: "failed",
      error: "ipc down",
    }),
  )
})

it("sends on every value change and keeps applied false until received", async () => {
  const { desktop, sent, pending } = fakeDesktop()
  const { result, rerender } = renderHook(
    ({ hide }) => useConsoleWindowSync(desktop, hide),
    { initialProps: { hide: false } },
  )

  expect(sent).toEqual([false])
  expect(result.current.applied).toBe(false)
  await act(async () => pending[0].resolve())
  expect(result.current.applied).toBe(true)

  // Within the render that changed the value, returns that it has not been received yet
  rerender({ hide: true })
  expect(result.current.applied).toBe(false)
  expect(sent).toEqual([false, true])
  await act(async () => pending[1].resolve())
  expect(result.current.applied).toBe(true)
})

it("reverting before receipt does not make applied true until the reverted value is received", async () => {
  const { desktop, sent, pending } = fakeDesktop()
  const { result, rerender } = renderHook(
    ({ hide }) => useConsoleWindowSync(desktop, hide),
    { initialProps: { hide: true } },
  )
  await act(async () => pending[0].resolve())

  rerender({ hide: false })
  rerender({ hide: true })
  expect(sent).toEqual([true, false, true])
  // The implementation side became false
  await act(async () => pending[1].resolve())
  expect(result.current.applied).toBe(false)
  await act(async () => pending[2].resolve())
  expect(result.current.applied).toBe(true)
})

it("if sending fails, shows why and resends, clearing the reason once delivered", async () => {
  vi.useFakeTimers()
  const { desktop, sent, pending } = fakeDesktop()
  const { result } = renderHook(() => useConsoleWindowSync(desktop, true))

  await act(async () => pending[0].reject(new Error("ipc down")))
  expect(result.current.syncError).toBe("ipc down")
  expect(result.current.applied).toBe(false)

  await act(async () => vi.advanceTimersByTime(2000))
  expect(sent).toEqual([true, true])
  await act(async () => pending[1].resolve())
  expect(result.current.syncError).toBe("")
  expect(result.current.applied).toBe(true)
})
