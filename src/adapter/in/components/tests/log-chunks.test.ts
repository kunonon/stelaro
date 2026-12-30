import { expect, it } from "vitest"
import { logChunks } from "@/adapter/in/components/log-chunks"

const chunksOf = (entries: [key: number, text: string][]) =>
  logChunks(
    entries.map(([key]) => ({ key })),
    (at) => entries[at][1],
  )

it("splits just before lines whose key is a multiple of 100, and ends every chunk but the last with a newline", () => {
  expect(
    chunksOf([
      [98, "a"],
      [99, ""],
      [100, "b"],
      [101, "c"],
      [200, ""],
    ]),
  ).toEqual([
    { key: "head", text: "a\n\n" },
    { key: 100, text: "b\nc\n" },
    { key: 200, text: "" },
  ])
  // If the first line is a boundary, there is no chunk with the fixed key
  expect(chunksOf([[100, "b"]])).toEqual([{ key: 100, text: "b" }])
  expect(chunksOf([])).toEqual([])
})

it("the boundaries of other chunks do not move even when another Pod's lines are inserted in time order and keys get out of order", () => {
  const before = chunksOf([
    [1, "a"],
    [100, "b"],
    [102, "d"],
    [200, "e"],
  ])
  const after = chunksOf([
    [1, "a"],
    [100, "b"],
    [205, "late"],
    [102, "d"],
    [200, "e"],
  ])
  expect(after.map(({ key }) => key)).toEqual(before.map(({ key }) => key))
  expect(after[0]).toEqual(before[0])
  expect(after[2]).toEqual(before[2])
})
