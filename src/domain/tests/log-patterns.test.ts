import { expect, it } from "vitest"
import { logPatterns, patternOf } from "@/domain/log-patterns"
import { logSource } from "@/domain/tests/log-source"

const shape = (text: string) => patternOf({ text })

it.each([
  ["2026-12-23T10:00:00.123Z took 12345 ms", "<time> took <number> ms"],
  ["2026-12-23 10:00:00,123 INFO ready", "<time> INFO ready"],
  [
    "I1223 10:00:00.123456 1 main.go:42] ok",
    "I<number> <time> 1 main.go:42] ok",
  ],
  ["Dec 23 10:00:00 host sshd", "<time> host sshd"],
  [
    '10.0.0.1 - - [23/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 5120',
    '<ip> - - [<time>] "GET / HTTP/1.1" 200 <number>',
  ],
  ["id=0f8fad5b-d9cb-469f-a165-70867728950e done", "id=<uuid> done"],
  ["trace 4bf92f3577b34da6 span", "trace <id> span"],
  ["from fd00:10:244::1f to ::1", "from <ip> to <ip>"],
  ["2001:db8:0:0:0:0:0:1 up", "<ip> up"],
  ["\u001b[31mfailed\u001b[0m after 1700000000", "failed after <number>"],
])("removes the varying value in %s", (text, pattern) => {
  expect(shape(text)).toBe(pattern)
})

it("keeps numbers of up to 3 digits and words that are not values", () => {
  expect(shape("GET /users 200")).not.toBe(shape("GET /users 500"))
  for (const text of [
    "retry 3 of 10",
    "std::string failed",
    "a: b: c",
    "facade",
  ])
    expect(shape(text)).toBe(text)
})

it("counts lines of the same pattern, showing the number of Pods that produced them and the first and last times, without counting dividers", () => {
  const line = (pod: string, second: number, text: string) => ({
    source: logSource(pod),
    time: `2026-12-23T10:00:0${second}.000000000Z`,
    text,
  })
  const { patterns, ranges, total } = logPatterns([
    line("web-1", 1, "took 1234 ms"),
    line("web-2", 2, "took 9999 ms"),
    line("web-1", 3, "stopped"),
    {
      ...line("web-1", 4, ""),
      divider: { kind: "restart", missed: false, ended: null },
    },
    line("web-1", 5, "took 5678 ms"),
    { ...line("web-1", 5, "  at main"), time: null },
  ])
  expect(total).toBe(5)
  expect(patterns).toEqual([
    {
      pattern: "took <number> ms",
      count: 3,
      pods: 2,
      first: "2026-12-23T10:00:01.000000000Z",
      last: "2026-12-23T10:00:05.000000000Z",
    },
    {
      pattern: "stopped",
      count: 1,
      pods: 1,
      first: "2026-12-23T10:00:03.000000000Z",
      last: "2026-12-23T10:00:03.000000000Z",
    },
    { pattern: "  at main", count: 1, pods: 1, first: null, last: null },
  ])
  expect(ranges.map(({ pod, lines }) => [pod, lines])).toEqual([
    ["web-1", 4],
    ["web-2", 1],
  ])
})
