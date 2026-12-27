import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createLogFollow } from "@/adapter/in/hooks/log-follow"
import { ENDED_MS, waitForText } from "@/adapter/in/hooks/log-wait"
import { logSource } from "@/domain/tests/log-source"
import type { LogWaitEnd } from "@/domain/waiting"
import type { LogEvent } from "@/port/cluster-api"

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

const at = (second: number) => `2026-12-01T00:00:0${second}.000000000Z`
const lines = (...texts: [number, string][]): LogEvent => ({
  kind: "lines",
  lines: texts.map(([second, text]) => ({ time: at(second), text })),
})

// One Pod's log followed while hidden
function follow() {
  let emit = (_event: LogEvent) => {}
  const started = createLogFollow(
    {
      streamLogs: async (_connectionId, _target, onEvent) => {
        emit = onEvent
        return () => {}
      },
    },
    "1",
    {
      groups: [
        {
          key: "g",
          label: "web",
          candidates: [
            { ...logSource("web-1"), isNew: false, finished: false },
          ],
          total: 1,
          unit: "pods",
          truncated: false,
          overlap: 0,
        },
      ],
      selection: "",
      previous: false,
      nameOf: ({ pod }) => pod,
    },
    { next: 0 },
    false,
  )
  const ends: LogWaitEnd[] = []
  const reading: boolean[] = []
  return {
    follow: started,
    emit: (event: LogEvent) => emit(event),
    ends,
    wait: (text: string) =>
      waitForText(started, text, {
        onEnd: (end) => ends.push(end),
        onStatus: (now) => reading.push(now),
      }),
    reading,
  }
}

it("checks only lines written after the word was set and finishes once on the first match", () => {
  const log = follow()
  log.emit(lines([1, "Ready"], [2, "boot"]))
  log.wait("ready")
  // Previous lines arrived again due to a reconnect or Retry
  log.emit(lines([1, "Ready"], [2, "boot"]))
  expect(log.ends).toEqual([])
  // Found even with color codes in the middle of the word, and in upper case
  log.emit(lines([3, "waiting"], [4, "server is \u001b[32mREA\u001b[0mDY"]))
  log.emit(lines([5, "ready again"]))
  expect(log.ends).toEqual([
    { kind: "found", line: "server is READY", time: at(4), pod: "web-1" },
  ])
})

it("for a log with no lines, once some time has passed since opening, treats all arriving lines as new", () => {
  const log = follow()
  vi.advanceTimersByTime(5_000)
  // The cluster's clock is behind the local one
  log.wait("ready")
  log.emit(lines([1, "ready"]))
  expect(log.ends).toHaveLength(1)
  // Right after opening, they may be lines written before, so decide by time
  const early = follow()
  early.wait("ready")
  early.emit(lines([1, "ready"]))
  expect(early.ends).toEqual([])
})

it("when all have ended and do not continue, finishes noting whether there may be unread lines", () => {
  const log = follow()
  log.wait("ready")
  log.emit({ kind: "restarted", at: null, missed: true, ended: null })
  log.emit({ kind: "end", error: null })
  expect(log.reading[log.reading.length - 1]).toBe(false)
  vi.advanceTimersByTime(ENDED_MS - 1)
  expect(log.ends).toEqual([])
  vi.advanceTimersByTime(1)
  expect(log.ends).toEqual([{ kind: "ended", missed: true }])
})

it("stopping following reports that waiting stopped, and cancelling reports nothing", () => {
  const log = follow()
  log.wait("ready")
  log.follow.stop()
  expect(log.ends).toEqual([{ kind: "stopped" }])
  const canceled = follow()
  canceled.wait("ready")()
  canceled.emit(lines([5, "ready"]))
  canceled.follow.stop()
  expect(canceled.ends).toEqual([])
})
