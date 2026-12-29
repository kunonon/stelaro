import { act, cleanup, renderHook } from "@testing-library/react"
import { StrictMode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { type ChangeRequest, useChange } from "@/adapter/in/hooks/useChange"
import type { ChangeOutcome, ResultLine } from "@/domain/change"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const DONE: ChangeOutcome = { kind: "done", object: "new", warnings: [] }

// A change made to wait until the response is returned
function restart(extra: Partial<ChangeRequest> = {}) {
  const replies: ((outcome: ChangeOutcome) => void)[] = []
  const send = vi.fn(
    () =>
      new Promise<ChangeOutcome>((resolve) => {
        replies.push(resolve)
      }),
  )
  const request: ChangeRequest = {
    question: "Restart Deployment web in shop on dev?",
    confirm: "Restart",
    doing: "Restarting…",
    done: "Restarted",
    send,
    ...extra,
  }
  return {
    request,
    send,
    reply: (outcome: ChangeOutcome) => act(async () => replies[0](outcome)),
  }
}

it("confirming the question sends and makes the result a row", async () => {
  const onDone = vi.fn()
  const { request, send, reply } = restart({ onDone })
  const { result } = renderHook(() => useChange("a"), { wrapper: StrictMode })
  act(() => result.current.ask(request))
  expect(result.current.asking).toBe(request)
  expect(send).not.toHaveBeenCalled()

  act(() => void result.current.confirm())
  expect(result.current.asking).toBeNull()
  expect(result.current.sending).toBe(true)
  expect(result.current.line).toEqual({ tone: "progress", text: "Restarting…" })

  await reply(DONE)
  expect(result.current.sending).toBe(false)
  expect(result.current.line).toEqual({ tone: "done", text: "Restarted" })
  expect(onDone).toHaveBeenCalledExactlyOnceWith("new")

  // While asking the next question, the previous result is hidden, and restored on cancel
  act(() => result.current.ask(request))
  expect(result.current.line).toBeNull()
  act(() => result.current.cancel())
  expect(result.current.line).toEqual({ tone: "done", text: "Restarted" })
})

it("cancelling does not send", async () => {
  const { request, send } = restart()
  const { result } = renderHook(() => useChange("a"))
  act(() => result.current.ask(request))
  act(() => result.current.cancel())
  expect(result.current.asking).toBeNull()
  await act(() => result.current.confirm())
  expect(send).not.toHaveBeenCalled()
})

it("confirming repeatedly sends once, and questions while sending are ignored", async () => {
  const { request, send, reply } = restart()
  const { result } = renderHook(() => useChange("a"))
  act(() => result.current.ask(request))
  act(() => {
    // Pressed twice within the same render
    void result.current.confirm()
    void result.current.confirm()
  })
  act(() => result.current.ask({ ...request, confirm: "Pause" }))
  expect(result.current.asking).toBeNull()
  await reply(DONE)
  expect(send).toHaveBeenCalledTimes(1)
  expect(result.current.line?.text).toBe("Restarted")
})

it("makes rows of rejection reasons and reasons for failing to send", async () => {
  const onDone = vi.fn()
  const { result } = renderHook(() => useChange("a"))
  const run = async (send: ChangeRequest["send"]) => {
    act(() => result.current.ask(restart({ send, onDone }).request))
    await act(() => result.current.confirm())
    return result.current.line
  }
  expect(
    await run(async () => ({ kind: "unanswered", error: "no response" })),
  ).toEqual({
    tone: "failed",
    text: "Could not confirm the result of the change",
    detail: "No response",
  })
  expect(
    await run(async () => {
      throw "read-only mode is on"
    }),
  ).toEqual({
    tone: "failed",
    text: "The change was not sent",
    detail: "Read-only mode is on",
  })
  expect(onDone).not.toHaveBeenCalled()
})

it("when the target changes, discards the question and shows no late result of the previous target", async () => {
  const onDone = vi.fn()
  const { request, reply } = restart({ onDone })
  const { result, rerender } = renderHook(({ target }) => useChange(target), {
    initialProps: { target: "a" },
  })
  act(() => result.current.ask(request))
  rerender({ target: "b" })
  expect(result.current.asking).toBeNull()
  // Returning to the previous target does not revive the question
  rerender({ target: "a" })
  expect(result.current.asking).toBeNull()

  act(() => result.current.ask(request))
  act(() => void result.current.confirm())
  rerender({ target: "b" })
  expect(result.current.sending).toBe(false)
  expect(result.current.line).toBeNull()
  // The new target can be changed without waiting for the previous target's response
  const next = restart()
  act(() => result.current.ask(next.request))
  await reply(DONE)
  expect(result.current.asking).toBe(next.request)
  expect(result.current.line).toBeNull()
  expect(onDone).not.toHaveBeenCalled()
})

it("after unmount, a late result does not call onDone", async () => {
  const onDone = vi.fn()
  const { request, reply } = restart({ onDone })
  const { result, unmount } = renderHook(() => useChange("a"))
  act(() => result.current.ask(request))
  act(() => void result.current.confirm())
  unmount()
  await reply(DONE)
  expect(onDone).not.toHaveBeenCalled()
})

it("follows progress after completion, but not when rejected", async () => {
  vi.useFakeTimers()
  let left = 1
  const progress = vi.fn(
    async (): Promise<ResultLine> =>
      left-- > 0
        ? { tone: "progress", text: "1 of 2 pods updated" }
        : { tone: "done", text: "Rolled out" },
  )
  const { request, reply } = restart({ progress })
  const { result } = renderHook(() => useChange("a"))
  act(() => result.current.ask(request))
  act(() => void result.current.confirm())
  expect(progress).not.toHaveBeenCalled()
  await reply(DONE)
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(result.current.sending).toBe(false)
  expect(result.current.line?.text).toBe("1 of 2 pods updated")
  await act(() => vi.advanceTimersByTimeAsync(2_000))
  expect(result.current.line).toEqual({ tone: "done", text: "Rolled out" })

  progress.mockClear()
  const refused = restart({ progress })
  act(() => result.current.ask(refused.request))
  act(() => void result.current.confirm())
  await refused.reply({ kind: "unanswered", error: "no response" })
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect(progress).not.toHaveBeenCalled()
})

it("a followed change also keeps the API server's warnings on the row to the end", async () => {
  vi.useFakeTimers()
  const lines: ResultLine[] = [
    { tone: "progress", text: "1 of 2", detail: "web-1 is pending" },
    { tone: "done", text: "Rolled out" },
  ]
  const { request, reply } = restart({
    progress: async () => lines.shift() as ResultLine,
  })
  const { result } = renderHook(() => useChange("a"))
  act(() => result.current.ask(request))
  act(() => void result.current.confirm())
  await reply({ ...DONE, warnings: ["deprecated", "would violate"] })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(result.current.line).toEqual({
    tone: "progress",
    text: "1 of 2",
    detail: "web-1 is pending\ndeprecated\nwould violate",
  })
  await act(() => vi.advanceTimersByTimeAsync(2_000))
  expect(result.current.line).toEqual({
    tone: "done",
    text: "Rolled out",
    detail: "deprecated\nwould violate",
  })
})

it("follows the previous change while asking and discards its row once sending starts", async () => {
  vi.useFakeTimers()
  let read = 0
  const progress = vi.fn(
    async (): Promise<ResultLine> => ({
      tone: "progress",
      text: `read ${++read}`,
    }),
  )
  const first = restart({ progress })
  const { result } = renderHook(() => useChange("a"))
  act(() => result.current.ask(first.request))
  act(() => void result.current.confirm())
  await first.reply({ ...DONE, warnings: ["deprecated"] })
  await act(() => vi.advanceTimersByTimeAsync(0))

  const second = restart({ doing: "Pausing…", done: "Paused" })
  act(() => result.current.ask(second.request))
  expect(result.current.line).toBeNull()
  await act(() => vi.advanceTimersByTimeAsync(2_000))
  act(() => result.current.cancel())
  expect(result.current.line?.text).toBe("read 2")

  act(() => result.current.ask(second.request))
  act(() => void result.current.confirm())
  expect(result.current.line).toEqual({ tone: "progress", text: "Pausing…" })
  await second.reply(DONE)
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect(result.current.line).toEqual({ tone: "done", text: "Paused" })
  expect(progress).toHaveBeenCalledTimes(2)
})
