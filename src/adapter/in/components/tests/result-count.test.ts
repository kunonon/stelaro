import { expect, it } from "vitest"
import { listCountText } from "@/adapter/in/components/result-count"

const table = (count: number, truncated = false) => ({
  rows: Array.from({ length: count }, (_, at) => ({
    key: `${at}`,
    name: `${at}`,
    namespace: null,
    cells: [],
  })),
  truncated,
})

it("groups digits in counts, and for a list cut off at the limit adds the range counted", () => {
  expect(listCountText(table(1), null)).toBe("1 item")
  expect(listCountText(table(5000, true), null)).toBe("first 5,000 items")
  expect(listCountText(table(0, true), 5000)).toBe("0 of the first 5,000 items")
  expect(listCountText(table(2), 1200)).toBe("2 of 1,200 items")
})

it("does not write the same number twice when a conditional read got everything; does if cut off", () => {
  expect(listCountText(table(1200), 1200, [], true)).toBe("1,200 items")
  expect(listCountText(table(3), 1200, [], true)).toBe("3 of 1,200 items")
  expect(listCountText(table(2, true), 2, ["a"], true)).toBe(
    "2 of 2 items read",
  )
})

it("does not say first when some of several namespaces are cut off, since fully read ones are included", () => {
  expect(listCountText(table(0, true), 5001, ["a"])).toBe(
    "0 of 5,001 items read",
  )
  expect(listCountText(table(5001, true), null, ["a"])).toBe("5,001 items read")
})
