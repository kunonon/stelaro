import { expect, it } from "vitest"
import { calloutShape, labelSide } from "@/adapter/in/components/usage-chart"

it("extends right if the leader is in the left third, left in the right third, and centers it in between", () => {
  expect(labelSide(0)).toBe("start")
  expect(labelSide(0.3)).toBe("start")
  expect(labelSide(0.5)).toBe("middle")
  expect(labelSide(0.7)).toBe("end")
  // The end of limits always extends leftward
  expect(labelSide(1)).toBe("end")
})

it("draws a straight line from directly below or above to a centered label", () => {
  // From the bottom of the bar (34) to just above the label placed at 50
  expect(calloutShape(0.5, 34, 50)).toEqual({
    side: "middle",
    lineTop: 34,
    lineHeight: 14,
    stub: null,
    shift: 0,
  })
  // From the top of the bar (24) to the bottom (16) of the label placed at 0
  expect(calloutShape(0.5, 24, 0)).toMatchObject({ lineTop: 16, lineHeight: 8 })
})

it("draws an L-shaped line bent at mid label height to an edge label, placing the label slightly away", () => {
  // Right end (limits): down from the bar bottom to the middle of the first level (58), then bend
  // left
  expect(calloutShape(1, 34, 50)).toEqual({
    side: "end",
    lineTop: 34,
    lineHeight: 25,
    stub: { top: 58, toward: -1 },
    shift: -18,
  })
  // Left end (low usage): up from the bar top to the middle of the label (8), then bend right
  expect(calloutShape(0.1, 24, 0)).toEqual({
    side: "start",
    lineTop: 8,
    lineHeight: 17,
    stub: { top: 8, toward: 1 },
    shift: 18,
  })
})
