import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createTerminalWait } from "@/adapter/in/hooks/terminal-wait"
import type { TerminalWaitEnd } from "@/domain/waiting"

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

function start(viewed = false) {
  const state = { viewed }
  const ends: TerminalWaitEnd[] = []
  const wait = createTerminalWait(
    () => state.viewed,
    (end) => ends.push(end),
  )
  return { state, ends, wait }
}

it("notifies only the first of bell, 30 seconds of silence and exit", () => {
  const bell = start()
  bell.wait.bell()
  bell.wait.closed("exit code 1")
  expect(bell.ends).toEqual([{ kind: "bell" }])

  const silent = start()
  vi.advanceTimersByTime(20_000)
  silent.wait.output()
  vi.advanceTimersByTime(29_000)
  expect(silent.ends).toEqual([])
  vi.advanceTimersByTime(1_000)
  silent.wait.bell()
  expect(silent.ends).toEqual([{ kind: "silent" }])

  const closed = start()
  expect(closed.wait.closed("exit code 1")).toBe(true)
  expect(closed.ends).toEqual([{ kind: "closed", error: "exit code 1" }])
})

it("does not notify while the terminal is viewed, and counts silence from when viewing stops", () => {
  const { state, ends, wait } = start(true)
  wait.bell()
  vi.advanceTimersByTime(60_000)
  expect(ends).toEqual([])
  state.viewed = false
  vi.advanceTimersByTime(29_000)
  expect(ends).toEqual([])
  vi.advanceTimersByTime(1_000)
  expect(ends).toEqual([{ kind: "silent" }])

  const viewed = start(true)
  expect(viewed.wait.closed("")).toBe(false)
  expect(viewed.ends).toEqual([])
  viewed.wait.stop()
})
