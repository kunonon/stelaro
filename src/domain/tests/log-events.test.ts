import { expect, it } from "vitest"
import { dividerText } from "@/domain/log"
import { lineTime, logEventLines } from "@/domain/log-events"
import { logSource } from "@/domain/tests/log-source"

const event = (
  key: string,
  uid: string,
  object: Record<string, unknown>,
  type = "Warning",
) => ({
  key,
  name: key,
  namespace: "shop",
  cells: [type],
  object: {
    involvedObject: { uid },
    reason: "BackOff",
    message: "Back-off restarting\nfailed container",
    ...object,
  },
})
const table = (rows: ReturnType<typeof event>[]) => ({
  columns: ["Type"],
  rows,
  truncated: false,
})
const web = logSource("web-1")
const sources = new Map([[web.uid, web]])
const all = () => ({ from: null, to: null })

it("puts event times into the same form as log lines", () => {
  expect(lineTime("2026-12-23T10:00:01Z")).toBe(
    "2026-12-23T10:00:01.000000000Z",
  )
  expect(lineTime("2026-12-23T10:00:01.123456Z")).toBe(
    "2026-12-23T10:00:01.123456000Z",
  )
  expect(lineTime("")).toBeNull()
})

it("shows only events of followed Pods, one line each in order of last occurrence, with the count", () => {
  const lines = logEventLines(
    table([
      event("late", web.uid, {
        count: 12,
        firstTimestamp: "2026-12-23T09:00:00Z",
        lastTimestamp: "2026-12-23T10:00:09Z",
      }),
      event("other", "someone-else", { lastTimestamp: "2026-12-23T10:00:05Z" }),
      event("undated", web.uid, {}),
      event("early", web.uid, {
        eventTime: "2026-12-23T10:00:03.5Z",
        series: { count: 3, lastObservedTime: "2026-12-23T10:00:04.5Z" },
      }),
    ]),
    sources,
    all,
  )
  expect(lines.map(({ time, divider }) => [time, divider])).toMatchObject([
    ["2026-12-23T10:00:04.500000000Z", { count: 3 }],
    [
      "2026-12-23T10:00:09.000000000Z",
      {
        kind: "event",
        type: "Warning",
        count: 12,
        message: "Back-off restarting failed container",
      },
    ],
  ])
  // Does not belong to a container.
  expect(lines[0].source).toMatchObject({ pod: "web-1", container: "" })
  // If it happens again, it is a separate line.
  const again = logEventLines(
    table([
      event("late", web.uid, {
        count: 13,
        lastTimestamp: "2026-12-23T10:00:19Z",
      }),
    ]),
    sources,
    all,
  )
  expect(again[0].id).not.toBe(lines[1].id)
})

it("does not show events outside the range read", () => {
  const rows = ["01", "02", "03", "04"].map((second) =>
    event(second, web.uid, { lastTimestamp: `2026-12-23T10:00:${second}Z` }),
  )
  const read = (from: string | null, to: string | null) =>
    logEventLines(table(rows), sources, () => ({
      from: from && `2026-12-23T10:00:${from}.000000000Z`,
      to: to && `2026-12-23T10:00:${to}.000000000Z`,
    })).map(({ time }) => time?.slice(17, 19))
  expect(read("02", "03")).toEqual(["02", "03"])
  expect(read("03", null)).toEqual(["03", "04"])
  expect(logEventLines(table(rows), sources, () => null)).toEqual([])
})

it("the event sentence lists type, reason, count, Pod, time and message", () => {
  const divider = {
    kind: "event",
    type: "Warning",
    reason: "BackOff",
    message: "Back-off restarting failed container",
    count: 12,
  } as const
  expect(dividerText(divider, "web-1", "10:00:09")).toBe(
    "── Warning BackOff (x12) for web-1, last at 10:00:09 · Back-off restarting failed container ──",
  )
  expect(dividerText({ ...divider, count: 1 }, "", "10:00:09")).toBe(
    "── Warning BackOff at 10:00:09 · Back-off restarting failed container ──",
  )
})
