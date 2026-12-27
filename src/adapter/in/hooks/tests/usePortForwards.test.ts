import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import {
  PortForwardsContext,
  type PortForwardsState,
  usePortForwardList,
  usePortForwards,
} from "@/adapter/in/hooks/usePortForwards"
import type {
  ForwardRequest,
  PortForward,
  StartOutcome,
} from "@/domain/port-forward"

afterEach(cleanup)

const forward = (id: number): PortForward => ({
  id,
  connectionId: "c1",
  namespace: "shop",
  target: { kind: "/Service", name: "web" },
  pod: "web-0",
  port: 8080,
  localPort: 8080 + id,
  tcpConnections: 0,
  error: null,
  failures: 0,
  lastFailure: null,
})

const request = (localPort: number | null = null): ForwardRequest => ({
  namespace: "shop",
  target: { kind: "/Service", name: "web" },
  port: 8080,
  localPort,
})

function fakeApi() {
  let send: (forwards: PortForward[]) => void = () => {}
  const unwatch = vi.fn()
  const api = {
    watchPortForwards: vi.fn(async (listener: typeof send) => {
      send = listener
      return unwatch
    }),
    startPortForward: vi.fn(
      async (_: string, _request: ForwardRequest): Promise<StartOutcome> => ({
        kind: "started",
        forward: forward(1),
      }),
    ),
    stopPortForward: vi.fn(async () => {}),
  }
  const desktop = { openUrl: vi.fn(async () => {}) }
  return {
    api,
    desktop,
    unwatch,
    send: (forwards: PortForward[]) => send(forwards),
  }
}

// Distributes the list subscribed at the root of the UI.
function providing(list: PortForwardsState) {
  return ({ children }: { children: ReactNode }) =>
    createElement(PortForwardsContext, { value: list }, children)
}

it("replaces with the arriving list, and unsubscribes when unmounted", async () => {
  const { api, unwatch, send } = fakeApi()
  const { result, unmount } = renderHook(() => usePortForwardList(api))
  await waitFor(() => expect(api.watchPortForwards).toHaveBeenCalledTimes(1))

  act(() => send([forward(1), forward(2)]))
  act(() => send([forward(2)]))
  expect(result.current.forwards.map(({ id }) => id)).toEqual([2])

  unmount()
  await waitFor(() => expect(unwatch).toHaveBeenCalled())
})

it("reads the distributed list and does not subscribe itself", () => {
  const { api, desktop } = fakeApi()
  const { result } = renderHook(() => usePortForwards(api, desktop), {
    wrapper: providing({ forwards: [forward(1)], error: "watch failed" }),
  })
  expect(result.current.forwards.map(({ id }) => id)).toEqual([1])
  expect(result.current.error).toBe("watch failed")
  expect(api.watchPortForwards).not.toHaveBeenCalled()
})

it("does not return the distributed list when not reading the list", () => {
  const { api, desktop } = fakeApi()
  const { result } = renderHook(() => usePortForwards(api, desktop, false), {
    wrapper: providing({ forwards: [forward(1)], error: "watch failed" }),
  })
  expect(result.current.forwards).toEqual([])
  expect(result.current.error).toBe("")
})

it("does not add a started forward to the list, but waits for it to arrive by subscription", async () => {
  const { api, desktop } = fakeApi()
  const { result } = renderHook(() => usePortForwards(api, desktop))

  await act(() => result.current.start("a", "c1", request()))
  expect(api.startPortForward).toHaveBeenCalledWith("c1", request())
  expect(result.current.forwards).toEqual([])
  expect(result.current.attemptOf("a")).toEqual({ starting: false, error: "" })
})

it("has starting true while starting, and back to false when finished", async () => {
  const { api, desktop } = fakeApi()
  let finish: () => void = () => {}
  api.startPortForward.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ kind: "started", forward: forward(1) })
      }),
  )
  const { result } = renderHook(() => usePortForwards(api, desktop))

  act(() => void result.current.start("a", "c1", request()))
  expect(result.current.attemptOf("a").starting).toBe(true)
  // Other rows stay clickable.
  expect(result.current.attemptOf("b").starting).toBe(false)
  await act(async () => finish())
  expect(result.current.attemptOf("a").starting).toBe(false)
})

it("shows the reason only on the row started when the local port is in use, and shows the result on the same row when restarted with another number", async () => {
  const { api, desktop } = fakeApi()
  api.startPortForward.mockResolvedValueOnce({
    kind: "portInUse",
    localPort: 8081,
  })
  const { result } = renderHook(() => usePortForwards(api, desktop), {
    wrapper: providing({ forwards: [forward(1)], error: "" }),
  })
  await act(() => result.current.start("a", "c2", request(8081)))
  expect(result.current.attemptOf("b").error).toBe("")
  // If the number is in the subscribed list, shows what it forwards to.
  expect(result.current.attemptOf("a").error).toBe(
    "Local port 8081 is used by the forward to svc/web:8080 in c1.",
  )

  api.startPortForward.mockResolvedValueOnce({
    kind: "failed",
    error: "no ready pod for service web (0 of 1 ready)",
  })
  await act(async () => result.current.attemptOf("a").onUseFreePort?.())
  expect(api.startPortForward).toHaveBeenLastCalledWith("c2", request(null))
  const failed = result.current.attemptOf("a")
  expect(failed.error).toBe("No ready pod for service web (0 of 1 ready)")
  // The number is not the reason, so another number is not suggested.
  expect(failed.onUseFreePort).toBeUndefined()
})

// On a screen whose list keeps changing, proceeds until row a is started on local 8081 and rejected
// as in use.
async function refusedIn(forwards: PortForward[], row = "a") {
  const { api, desktop } = fakeApi()
  api.startPortForward.mockResolvedValueOnce({
    kind: "portInUse",
    localPort: 8081,
  })
  let list: PortForwardsState = { forwards, error: "" }
  const { result, rerender } = renderHook(() => usePortForwards(api, desktop), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(PortForwardsContext, { value: list }, children),
  })
  await act(() => result.current.start(row, "c1", request(8081)))
  return {
    error: () => result.current.attemptOf(row).error,
    show: (forwards: PortForward[]) => {
      list = { forwards, error: "" }
      rerender()
    },
  }
}
const other: PortForward = {
  ...forward(1),
  target: { kind: "/Service", name: "other" },
}

it("clears the reason, without blaming another program, when the forward on the busy number stops", async () => {
  const { error, show } = await refusedIn([other])
  expect(error()).toContain("used by the forward to svc/other:8080")
  // The reason does not change when an unrelated forward is added.
  show([other, { ...other, id: 5, localPort: 9000 }])
  expect(error()).toContain("used by the forward to svc/other:8080")
  show([])
  expect(error()).toBe("")
})

it("clears the reason when the same target is started from another row, and does not bring it back after stopping", async () => {
  const { error, show } = await refusedIn([])
  expect(error()).toBe("Local port 8081 is used by another program.")
  // The same target in another cluster does not clear it.
  const elsewhere = { ...forward(2), connectionId: "c2" }
  show([elsewhere])
  expect(error()).not.toBe("")
  show([elsewhere, forward(3)])
  expect(error()).toBe("")
  show([])
  expect(error()).toBe("")
})

it("shows the forward that took the number when it arrives in the list after the failure", async () => {
  const { error, show } = await refusedIn([])
  show([other])
  expect(error()).toContain("used by the forward to svc/other:8080")
})

it("keeps the reason when stopping or opening fails, and clears it on the next operation", async () => {
  const { api, desktop } = fakeApi()
  const { result } = renderHook(() => usePortForwards(api, desktop))

  api.stopPortForward.mockRejectedValueOnce("port forward 1 is not running")
  await act(() => result.current.stop(forward(1)))
  expect(api.stopPortForward).toHaveBeenCalledWith(1)
  expect(result.current.error).toBe("Port forward 1 is not running")

  desktop.openUrl.mockRejectedValueOnce("no browser")
  await act(() => result.current.open("http://127.0.0.1:8080"))
  expect(result.current.error).toBe("No browser")

  await act(() => result.current.stop(forward(1)))
  expect(result.current.error).toBe("")
})

it("shows operation failures before subscription failures", async () => {
  const { api, desktop } = fakeApi()
  desktop.openUrl.mockRejectedValueOnce("no browser")
  const { result } = renderHook(() => usePortForwards(api, desktop), {
    wrapper: providing({ forwards: [], error: "watch failed" }),
  })
  expect(result.current.error).toBe("watch failed")

  await act(() => result.current.open("http://127.0.0.1:8080"))
  expect(result.current.error).toBe("No browser")
})

it("keeps the reason when the subscription cannot be started", async () => {
  const { api } = fakeApi()
  api.watchPortForwards.mockRejectedValueOnce("ipc unavailable")
  const { result } = renderHook(() => usePortForwardList(api))

  await waitFor(() => expect(result.current.error).toBe("Ipc unavailable"))
})

it("unsubscribes right after the subscription is established when unmounted before that", async () => {
  const unwatch = vi.fn()
  let established: (unwatch: () => void) => void = () => {}
  let send: (forwards: PortForward[]) => void = () => {}
  const api = {
    watchPortForwards: vi.fn((listener: typeof send) => {
      send = listener
      return new Promise<() => void>((resolve) => {
        established = resolve
      })
    }),
  }
  const { unmount } = renderHook(() => usePortForwardList(api))

  unmount()
  act(() => send([forward(1)]))
  expect(unwatch).not.toHaveBeenCalled()
  await act(async () => established(unwatch))

  expect(unwatch).toHaveBeenCalledTimes(1)
})

it("discards lists arriving from the previous subscription after resubscribing", async () => {
  const senders: ((forwards: PortForward[]) => void)[] = []
  const watch = async (listener: (forwards: PortForward[]) => void) => {
    senders.push(listener)
    return () => {}
  }
  const { result, rerender } = renderHook(
    ({ api }) => usePortForwardList(api),
    { initialProps: { api: { watchPortForwards: watch } } },
  )
  await waitFor(() => expect(senders).toHaveLength(1))
  act(() => senders[0]([forward(1)]))

  // When the port changes, subscribes again.
  rerender({ api: { watchPortForwards: watch } })
  await waitFor(() => expect(senders).toHaveLength(2))
  // It is a replacing hook, so sends from the new subscription first and checks that an old list
  // arriving later does not overwrite it.
  act(() => senders[1]([forward(3)]))
  act(() => senders[0]([forward(2)]))
  expect(result.current.forwards.map(({ id }) => id)).toEqual([3])
})
