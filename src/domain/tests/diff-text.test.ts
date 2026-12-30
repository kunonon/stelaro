import { expect, it } from "vitest"
import { diffText } from "@/domain/diff-text"

const lines = (...items: (string | number)[]) => `${items.join("\n")}\n`

it("is empty when there is no difference, and otherwise writes unified format with 3 lines of context", () => {
  const before = lines(1, 2, 3, 4, 5, 6, 7, 8, 9)
  expect(diffText(before, before)).toBe("")
  expect(diffText(before, before.replace("5", "five\nplus"))).toBe(
    [
      "@@ -2,7 +2,8 @@",
      " 2",
      " 3",
      " 4",
      "-5",
      "+five",
      "+plus",
      " 6",
      " 7",
      " 8",
    ].join("\n"),
  )
})

it("splits distant changes into separate hunks and merges nearby ones into one", () => {
  const all = Array.from({ length: 30 }, (_, at) => `l${at + 1}`)
  const change = (...at: number[]) =>
    lines(...all.map((line, index) => (at.includes(index + 1) ? "x" : line)))
  const heads = (after: string) =>
    diffText(lines(...all), after)
      .split("\n")
      .filter((line) => line.startsWith("@@"))
  expect(heads(change(5, 20))).toEqual(["@@ -2,7 +2,7 @@", "@@ -17,7 +17,7 @@"])
  expect(heads(change(5, 11))).toEqual(["@@ -2,13 +2,13 @@"])
  // The numbers of later hunks shift by the number of added lines.
  expect(heads(change(20).replace("l5\n", "l5\nnew\n"))).toEqual([
    "@@ -3,6 +3,7 @@",
    "@@ -17,7 +18,7 @@",
  ])
})

it("writes a difference against an empty body, and a difference that only removes lines", () => {
  expect(diffText("", lines("a"))).toBe("@@ -0,0 +1,1 @@\n+a")
  expect(diffText(lines("a", "b"), lines("b"))).toBe("@@ -1,2 +1,1 @@\n-a\n b")
})

it("writes a change that is too large as one whole replacement", () => {
  const many = (name: string) =>
    lines(...Array.from({ length: 2500 }, (_, at) => `${name}${at}`))
  const [head, first, ...rest] = diffText(many("a"), many("b")).split("\n")
  expect(head).toBe("@@ -1,2500 +1,2500 @@")
  expect(first).toBe("-a0")
  expect(rest).toHaveLength(4999)
})
