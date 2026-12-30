import { expect, it } from "vitest"
import { type LogExcerpt, logExcerpt } from "@/domain/log-excerpt"

const excerpt = (overrides: Partial<LogExcerpt> = {}): LogExcerpt => ({
  context: "kind-dev",
  namespaces: ["shop"],
  pods: ["web-1"],
  containers: ["app"],
  previous: false,
  filter: null,
  pattern: null,
  missed: false,
  lines: [
    { time: "2026-12-06T10:00:01.000000000Z", text: "first" },
    { time: null, text: "no time" },
    {
      time: "2026-12-06T10:00:02.000000000Z",
      text: "── restarted ──",
      divider: true,
    },
  ],
  ...overrides,
})

it("copies lines in a code fence with the source and UTC range, not counting dividers as lines", () => {
  expect(logExcerpt(excerpt())).toBe(
    [
      "Context: kind-dev",
      "Namespace: shop",
      "Pod: web-1",
      "Container: app",
      "Previous run: no",
      "Time (UTC): 2026-12-06T10:00:01.000000000Z to 2026-12-06T10:00:01.000000000Z",
      "Lines: 2",
      "",
      "```",
      "first",
      "no time",
      "── restarted ──",
      "```",
    ].join("\n"),
  )
})

it("writes possible gaps only with a marked divider, and writes the filter and multiple Pods", () => {
  const text = logExcerpt(
    excerpt({
      pods: ["web-1", "web-2"],
      previous: true,
      filter: "error",
      pattern: "took <number> ms",
      missed: true,
      lines: [{ time: null, text: "a ``` b" }],
    }),
  )
  expect(text).toContain("Pods: web-1, web-2")
  expect(text).toContain("Previous run: yes")
  expect(text).toContain("Time (UTC): unknown")
  expect(text).toContain("Filter: only lines matching error")
  expect(text).toContain("Filter: only lines of the pattern took <number> ms")
  expect(text).toContain("Some lines may be missing")
  // Makes the fence longer so that ``` in the body does not close it.
  expect(text.endsWith("````\na ``` b\n````")).toBe(true)
})
