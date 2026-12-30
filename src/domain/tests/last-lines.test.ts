import { expect, it } from "vitest"
import { runOfLines, tailLines } from "@/domain/last-lines"

it("splits the leading time from the body, keeps lines without a time, and does not count the final newline as a line", () => {
  expect(
    tailLines(
      "2026-12-22T10:03:12.123456789Z panic: no database\r\n2026-12-22T10:03:12.2Z \nplain text\n",
    ),
  ).toEqual([
    { time: "2026-12-22T10:03:12.123456789Z", text: "panic: no database" },
    { time: "2026-12-22T10:03:12.2Z", text: "" },
    { time: "", text: "plain text" },
  ])
  expect(tailLines("")).toEqual([])
})

it("detects whether the lines read belong to a run later or earlier than the one shown", () => {
  const times = {
    startedAt: "2026-12-22T10:03:00Z",
    finishedAt: "2026-12-22T10:03:12Z",
  }
  const of = (time: string) => runOfLines([{ time, text: "x" }], times)
  expect(of("2026-12-22T10:03:05Z")).toBe("same")
  // The finish time is truncated to seconds.
  expect(of("2026-12-22T10:03:12.999999999Z")).toBe("same")
  expect(of("2026-12-22T10:03:13.000000001Z")).toBe("later")
  expect(of("2026-12-22T10:02:59.9Z")).toBe("earlier")
  // Without a time, it is not decided.
  expect(of("")).toBe("same")
  expect(
    runOfLines([{ time: "2026-12-22T10:03:05Z", text: "x" }], {
      startedAt: "",
      finishedAt: "",
    }),
  ).toBe("same")
})
