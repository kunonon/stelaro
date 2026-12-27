import { expect, it } from "vitest"
import { fieldChanges, isSameValue } from "@/domain/field-changes"
import { parseManifest } from "@/domain/manifest"

const labels = (before: unknown, after: unknown) =>
  fieldChanges(before, after).map((change) => change.label)

it("turns a value moved elsewhere by indentation into a removed field and an added field", () => {
  const read = (text: string) => parseManifest(text).value
  expect(
    labels(
      read("spec:\n  a:\n    b: 1\n    c: 2\n"),
      read("spec:\n  a:\n    b: 1\n  c: 2\n"),
    ),
  ).toEqual(["spec.a.c", "spec.c"])
})

it("matches arrays whose elements all have unique names by name, numbered by position in after", () => {
  const before = {
    env: [
      { name: "A", value: "1" },
      { name: "B", value: "2" },
    ],
  }
  const after = {
    env: [
      { name: "NEW", value: "0" },
      { name: "A", value: "1" },
      { name: "B", value: "3" },
    ],
  }
  expect(fieldChanges(before, after, before)).toEqual([
    {
      label: "env[B].value",
      path: ["env", 2, "value"],
      before: "2",
      after: "3",
      others: ["2"],
    },
    {
      label: "env[NEW]",
      path: ["env", 0],
      before: undefined,
      after: { name: "NEW", value: "0" },
      others: [undefined],
    },
  ])
})

it("makes the array a single change when only the order of name-matched elements differs", () => {
  const list = [{ name: "A" }, { name: "B" }, { name: "C" }]
  expect(labels({ env: list }, { env: [list[1], list[0], list[2]] })).toEqual([
    "env",
  ])
  // Merely inserting an element in the middle does not change the order.
  expect(
    labels({ env: list }, { env: [list[0], { name: "X" }, ...list.slice(1)] }),
  ).toEqual(["env[X]"])
})

it.each([
  ["an array without names", [1, 2], [1, 3, 4], ["a[1]", "a[2]"]],
  [
    "an array with duplicate names",
    [
      { name: "x", v: 1 },
      { name: "x", v: 2 },
    ],
    [
      { name: "x", v: 1 },
      { name: "x", v: 3 },
    ],
    ["a[1].v"],
  ],
])("matches %s by position", (_, before, after, expected) => {
  expect(labels({ a: before }, { a: after })).toEqual(expected)
})

it("makes a missing side or a shape mismatch one change for the whole block, and treats null as absent", () => {
  expect(labels({ spec: { a: { b: 1, c: 2 } } }, { spec: {} })).toEqual([
    "spec.a",
  ])
  expect(labels({ a: { b: 1 } }, { a: [1] })).toEqual(["a"])
  expect(labels({ a: null, b: 1 }, { b: 1, c: null })).toEqual([])
  expect(isSameValue({ a: { x: 1, y: null } }, { a: { x: 1 } })).toBe(true)
  expect(isSameValue({ a: {} }, {})).toBe(false)
})

it("brackets keys with symbols, and does not mistake a key like toString for an inherited value", () => {
  expect(
    labels(
      { data: {} },
      { data: { "app.yaml": "a", plain: "b", toString: "c" } },
    ),
  ).toEqual(["data[app.yaml]", "data.plain", "data.toString"])
})
