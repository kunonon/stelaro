import { expect, it } from "vitest"
import {
  clampLeft,
  dropIndex,
  EDGE_SPEED,
  EDGE_ZONE,
  edgeScrollSpeed,
  gapOf,
  ghostInsertIndex,
  ghostOrder,
  REVEAL_PAD,
  revealScrollLeft,
  shiftFor,
  TAB_GAP,
  tabChange,
} from "@/adapter/in/components/tab-strip"

it("tabChange distinguishes one added, one removed and order-only changes", () => {
  expect(tabChange(["a", "b"], ["a", "b", "c"])).toEqual({
    kind: "opened",
    id: "c",
  })
  expect(tabChange(["a", "b", "c"], ["a", "c"])).toEqual({
    kind: "closed",
    id: "b",
    index: 1,
    rightIds: ["c"],
  })
  expect(tabChange(["a", "b", "c"], ["c", "a", "b"])).toEqual({
    kind: "reordered",
  })
})

it("tabChange is null for the first render, same order, restore at startup and replacement of the last tab", () => {
  expect(tabChange([], ["a"])).toBeNull()
  expect(tabChange(["a", "b"], ["a", "b"])).toBeNull()
  // Restore at startup: one disappears and several appear
  expect(tabChange(["tab-1"], ["tab-2", "tab-3"])).toBeNull()
  // Closing the last one opens a new tab: one disappears and one appears
  expect(tabChange(["tab-1"], ["tab-2"])).toBeNull()
})

const slots = [
  { left: 4, width: 100 },
  { left: 108, width: 60 },
  { left: 172, width: 140 },
]

it("dropIndex changes only when the held tab's center passes another's center, also with differing widths", () => {
  // Move the 0th to the right. The center of the 1st is 138 and of the 2nd is 242.
  expect(dropIndex(slots, 0, 137)).toBe(0)
  expect(dropIndex(slots, 0, 139)).toBe(1)
  expect(dropIndex(slots, 0, 243)).toBe(2)
  // Move the 2nd to the left
  expect(dropIndex(slots, 2, 139)).toBe(2)
  expect(dropIndex(slots, 2, 137)).toBe(1)
  expect(dropIndex(slots, 2, 53)).toBe(0)
})

it("dropIndex returns the end position when same-width centers coincide at the end", () => {
  const even = [
    { left: 4, width: 100 },
    { left: 108, width: 100 },
    { left: 212, width: 100 },
  ]
  expect(dropIndex(even, 0, 262)).toBe(2)
  expect(dropIndex(even, 2, 54)).toBe(0)
  // Does not move while at its original position
  expect(dropIndex(even, 1, 158)).toBe(1)
})

it("shiftFor shifts only tabs between the original and drop positions, by the held tab's width plus gap", () => {
  const distance = 100 + TAB_GAP
  // 0 to 2: 1 and 2 move left
  expect([0, 1, 2, 3].map((index) => shiftFor(index, 0, 2, distance))).toEqual([
    0,
    -distance,
    -distance,
    0,
  ])
  // 3 to 1: 1 and 2 move right
  expect([0, 1, 2, 3].map((index) => shiftFor(index, 3, 1, distance))).toEqual([
    0,
    distance,
    distance,
    0,
  ])
  expect(shiftFor(1, 2, 2, distance)).toBe(0)
})

it("clampLeft keeps within the minimum and maximum", () => {
  expect(clampLeft(-10, 4, 200)).toBe(4)
  expect(clampLeft(120, 4, 200)).toBe(120)
  expect(clampLeft(250, 4, 200)).toBe(200)
})

it("edgeScrollSpeed is faster nearer the edge within EDGE_ZONE, maximal outside and 0 in the middle", () => {
  expect(edgeScrollSpeed(500, 0, 1000)).toBe(0)
  expect(edgeScrollSpeed(EDGE_ZONE, 0, 1000)).toBe(0)
  expect(edgeScrollSpeed(EDGE_ZONE / 2, 0, 1000)).toBe(-EDGE_SPEED / 2)
  expect(edgeScrollSpeed(-50, 0, 1000)).toBe(-EDGE_SPEED)
  expect(edgeScrollSpeed(1000 - EDGE_ZONE / 4, 0, 1000)).toBe(
    (EDGE_SPEED * 3) / 4,
  )
  expect(edgeScrollSpeed(1200, 0, 1000)).toBe(EDGE_SPEED)
})

it("revealScrollLeft returns a position that fits the tab with REVEAL_PAD on both sides when it is not visible", () => {
  // The visible range is 100 to 400
  expect(revealScrollLeft({ left: 200, width: 100 }, 100, 300)).toBeNull()
  expect(revealScrollLeft({ left: 110, width: 100 }, 100, 300)).toBe(
    110 - REVEAL_PAD,
  )
  expect(revealScrollLeft({ left: 350, width: 100 }, 100, 300)).toBe(
    350 + 100 + REVEAL_PAD - 300,
  )
  expect(revealScrollLeft({ left: 10, width: 100 }, 100, 300)).toBe(0)
  // A tab wider than the visible range shows its left edge
  expect(revealScrollLeft({ left: 500, width: 400 }, 100, 300)).toBe(
    500 - REVEAL_PAD,
  )
})

it("ghostOrder places just before the first tab that was on the right at close and remains; at the end if none", () => {
  expect(ghostOrder(["c", "d"], ["a", "c", "d"])).toBe(3 * 1 - 1)
  // If the right neighbor is closed too, just before the tab after it
  expect(ghostOrder(["c", "d"], ["a", "d"])).toBe(3 * 1 - 1)
  expect(ghostOrder(["c"], ["a", "b"])).toBe(3 * 2 - 1)
  expect(ghostOrder(["a", "b"], ["a", "b"])).toBe(-1)
})

it("ghostInsertIndex inserts before the first ghost without the closed tab on its right; at the end for left to right", () => {
  // Close b in [x, a, b], then a (right to left). a is not to the right of b's ghost.
  expect(ghostInsertIndex([{ rightIds: [] }], "a")).toBe(0)
  // Close a in [x, a, b, c], then b (left to right). b is to the right of a's ghost.
  expect(ghostInsertIndex([{ rightIds: ["b", "c"] }], "b")).toBe(1)
  // Three from right to left: a goes where the ghosts of c and b are
  expect(ghostInsertIndex([{ rightIds: ["c"] }, { rightIds: [] }], "a")).toBe(0)
  expect(ghostInsertIndex([], "a")).toBe(0)
})

it("gapOf measures the current gap from the tab layout; 0 with one tab", () => {
  expect(
    gapOf([
      { left: 10, width: 100 },
      { left: 127, width: 80 },
    ]),
  ).toBe(17)
  expect(gapOf([{ left: 10, width: 100 }])).toBe(0)
})
