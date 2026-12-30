import { expect, it } from "vitest"
import {
  ARROW_LENGTH,
  CARD_GAP,
  CARD_PADDING,
  CARD_WIDTH,
  COLUMN_GAP,
  edgePath,
  edgeRoute,
  fitScale,
  HEADER_HEIGHT,
  headerOf,
  layoutMap,
  type MapLayout,
  MIN_SCALE,
  type Point,
  type Rect,
  ROW_HEIGHT,
} from "@/adapter/in/components/map-layout"

const card = (id: string, rows: number) => ({
  id,
  rows: Array.from({ length: rows }, (_, index) => `${id}/${index}`),
})

// Samples the x of the edgePath curve with t divided into 100. lineEnd is the end of the straight
// part (the base of the arrowhead).
const curveOf = (path: string) => {
  const [sx, , c1x, , c2x, , ex, , lineEnd] = (
    path.match(/-?[\d.]+/g) ?? []
  ).map(Number)
  const xs = Array.from({ length: 101 }, (_, step) => {
    const t = step / 100
    return (
      (1 - t) ** 3 * sx +
      3 * (1 - t) ** 2 * t * c1x +
      3 * (1 - t) * t ** 2 * c2x +
      t ** 3 * ex
    )
  })
  return { xs, lineEnd }
}

// Arrows to the same or adjacent column are connected without looking at the layout. Passed when
// connecting manually placed positions.
const NO_CARDS = layoutMap([])

const heightOf = (rows: number) =>
  HEADER_HEIGHT + CARD_PADDING * 2 + ROW_HEIGHT * rows

it("packs cards from the shortest column", () => {
  // a is tall, so two columns bring the width-to-height ratio closer to 4:3
  const layout = layoutMap([
    card("a", 30),
    card("b", 1),
    card("c", 1),
    card("d", 0),
  ])
  const second = CARD_WIDTH + COLUMN_GAP

  expect(layout.cards.get("a")).toEqual({
    x: 0,
    y: 0,
    width: CARD_WIDTH,
    height: heightOf(30),
  })
  expect(layout.cards.get("b")).toMatchObject({ x: second, y: 0 })
  // The third and later cards go in the shorter column (below b). A namespace with no rows is a
  // heading-only card.
  expect(layout.cards.get("c")).toMatchObject({
    x: second,
    y: heightOf(1) + CARD_GAP,
  })
  expect(layout.cards.get("d")).toEqual({
    x: second,
    y: (heightOf(1) + CARD_GAP) * 2,
    width: CARD_WIDTH,
    height: HEADER_HEIGHT,
  })
  expect(layout.width).toBe(CARD_WIDTH * 2 + COLUMN_GAP)
  // Leave a passage for crossing arrows below the tallest column
  expect(layout.height).toBe(heightOf(30) + CARD_GAP)
})

it("decides the column count from content alone, choosing the one that shows the whole largest in a 4:3 frame", () => {
  const cards = Array.from({ length: 12 }, (_, index) => card(`n${index}`, 5))
  const layout = layoutMap(cards)

  // 1 or 2 columns are too tall, and 4 columns too wide
  expect(layout.width).toBe(CARD_WIDTH * 3 + COLUMN_GAP * 2)
  expect(layout.height).toBe(heightOf(5) * 4 + CARD_GAP * 4)
  // The same content gives the same layout however many times it is laid out (it takes no zoom or
  // screen size)
  expect(layoutMap(cards)).toEqual(layout)
})

it("rows are laid out below the card heading at equal height", () => {
  // Few, so 1 column. b is below a.
  const layout = layoutMap([card("a", 1), card("b", 3)])
  const top = heightOf(1) + CARD_GAP

  expect(layout.rows.get("b/2")).toEqual({
    x: CARD_PADDING,
    y: top + HEADER_HEIGHT + CARD_PADDING + ROW_HEIGHT * 2,
    width: CARD_WIDTH - CARD_PADDING * 2,
    height: ROW_HEIGHT,
  })
  const header = headerOf({ x: 10, y: 20, width: CARD_WIDTH, height: 300 })
  expect(header).toEqual({
    x: 10,
    y: 20,
    width: CARD_WIDTH,
    height: HEADER_HEIGHT,
  })
})

it("leaves no spare columns when there are few cards", () => {
  expect(layoutMap([card("a", 1)]).width).toBe(CARD_WIDTH)
  expect(layoutMap([])).toMatchObject({ width: CARD_WIDTH, height: 0 })
})

it("Fit uses the largest zoom at which the whole layout fits, not above 1 nor below the minimum", () => {
  const layout = layoutMap(
    Array.from({ length: 6 }, (_, index) => card(`n${index}`, 10)),
  )

  expect(
    fitScale(layout, { width: layout.width * 2, height: layout.height * 2 }),
  ).toBe(1)
  // Fit to the tighter direction
  expect(
    fitScale(layout, { width: layout.width / 2, height: layout.height }),
  ).toBe(0.5)
  expect(
    fitScale(layout, { width: layout.width, height: layout.height * 0.4 }),
  ).toBe(0.4)
  expect(fitScale(layout, { width: 10, height: 10 })).toBe(MIN_SCALE)
  // With no cards, unchanged
  expect(fitScale(layoutMap([]), { width: 100, height: 100 })).toBe(1)
})

it("an arrow looping in the same column bulges at most half the column gap (not overlapping adjacent cards or arrowheads)", () => {
  const layout = layoutMap(
    Array.from({ length: 12 }, (_, index) => card(`n${index}`, 5)),
  )
  // n0 and n3 are both in the left column
  const from = layout.rows.get("n0/0")
  const to = layout.rows.get("n3/4")
  if (!from || !to) throw new Error("rows are missing")
  expect(from.x).toBe(to.x)
  const right = Math.max(...curveOf(edgePath(from, to, 0, layout)).xs)
  expect(right).toBeGreaterThan(CARD_WIDTH)
  expect(right).toBeLessThanOrEqual(CARD_WIDTH + COLUMN_GAP / 2)
})

it("arrows connect the near edges, loop around the right in the same column, and are straight before the arrowhead", () => {
  const left = { x: 0, y: 0, width: 100, height: 20 }
  const right = { x: 500, y: 100, width: 100, height: 20 }
  const below = { x: 0, y: 200, width: 100, height: 20 }

  // Left to right: from the right edge of the left one to the left edge of the right one. The line
  // ends short by the arrowhead length (11), and the 8 before that is straight.
  expect(edgePath(left, right, 0, NO_CARDS)).toBe(
    "M 100 10 C 290.5 10, 290.5 110, 481 110 L 489 110",
  )
  // Right to left: from the left edge of the right one to the right edge of the left one
  expect(edgePath(right, left, 0, NO_CARDS)).toBe(
    "M 500 110 C 309.5 110, 309.5 10, 119 10 L 111 10",
  )
  // Same column: both right edges
  expect(edgePath(left, below, 0, NO_CARDS)).toBe(
    "M 100 10 C 148 10, 167 210, 119 210 L 111 210",
  )
  // Offset up and down
  expect(edgePath(left, right, 4, NO_CARDS)).toBe(
    "M 100 14 C 290.5 14, 290.5 114, 481 114 L 489 114",
  )
})

it("even with a narrow gap as to an adjacent column, the line does not loop behind the rearmost of the from edge and arrowhead base", () => {
  // With a gap of 16, only the 5 left after the arrowhead (11) is made straight.
  // If the gap is narrower than the arrowhead, the arrowhead base is behind the from edge. Even
  // then, the line does not go behind that base.
  for (const gap of [16, 11, 5, 0]) {
    const left = { x: 0, y: 0, width: 340, height: 20 }
    const next = { x: 340 + gap, y: 300, width: 340, height: 20 }
    for (const [from, to, rightward] of [
      [left, next, true],
      [next, left, false],
    ] as const) {
      const { xs, lineEnd } = curveOf(edgePath(from, to, 0, NO_CARDS))
      const edge = rightward ? 340 : 340 + gap
      expect(xs[0]).toBe(edge)
      expect(lineEnd).toBe(
        rightward ? 340 + gap - ARROW_LENGTH : 340 + ARROW_LENGTH,
      )
      for (const x of xs) {
        if (rightward) expect(x).toBeGreaterThanOrEqual(Math.min(edge, lineEnd))
        else expect(x).toBeLessThanOrEqual(Math.max(edge, lineEnd))
      }
    }
  }
})

// A layout for checking arrows to columns 2 or more apart. Card heights differ, so that the columns
// in between have 2 or more gaps.
const SIZES = [1, 6, 3, 9, 2, 4, 7, 1, 5, 3, 8, 2, 0, 6, 1, 4, 2, 9, 3, 5]
const farLayouts = [12, 20].map((count) =>
  layoutMap(
    Array.from({ length: count }, (_, index) =>
      card(`n${index}`, SIZES[index]),
    ),
  ),
)

// The positions that serve as arrow ends: rows and card headings
const endsOf = (layout: MapLayout) => [
  ...layout.rows.values(),
  ...[...layout.cards.values()].map(headerOf),
]
const cardOf = (layout: MapLayout, rect: Rect) =>
  [...layout.cards.values()].find(
    (card) =>
      rect.x >= card.x &&
      rect.x < card.x + card.width &&
      rect.y >= card.y &&
      rect.y < card.y + card.height,
  )
const columnIndex = (rect: Rect) =>
  Math.round(rect.x / (CARD_WIDTH + COLUMN_GAP))

// Whether a vertical or horizontal segment passes inside a rectangle expanded by margin (merely
// touching the edge does not count)
const crosses = (a: Point, b: Point, rect: Rect, margin: number) =>
  Math.max(a.x, b.x) > rect.x - margin &&
  Math.min(a.x, b.x) < rect.x + rect.width + margin &&
  Math.max(a.y, b.y) > rect.y - margin &&
  Math.min(a.y, b.y) < rect.y + rect.height + margin

it("the layout for checking arrows 2 or more columns apart has 3 or more columns and 2 or more gaps in the middle ones", () => {
  for (const layout of farLayouts) {
    expect(layout.columns.length).toBeGreaterThanOrEqual(3)
    expect(
      layout.columns.slice(1, -1).some((column) => column.length >= 3),
    ).toBe(true)
    // The cards of each column are ordered from the top
    for (const column of layout.columns) {
      const ys = column.map((rect) => rect.y)
      expect(ys).toEqual([...ys].sort((a, b) => a - b))
    }
  }
})

it("arrows 2 or more columns apart run down column gaps and cross middle columns in gaps, clear of cards (leftward too)", () => {
  let checked = 0
  for (const layout of farLayouts) {
    const cards = [...layout.cards.values()]
    for (const from of endsOf(layout)) {
      for (const to of endsOf(layout)) {
        if (Math.abs(columnIndex(from) - columnIndex(to)) < 2) continue
        // The per-direction offset the UI uses (±3) and the ends of the allowed range (±9)
        for (const [shift, offset] of [
          [-4, 0],
          [-4, 3],
          [4, -3],
          [-4, 9],
          [4, -9],
        ]) {
          const route = edgeRoute(from, to, shift, layout, offset)
          if (!route) throw new Error("route is missing")
          const own = [cardOf(layout, from), cardOf(layout, to)]
          route.slice(1).forEach((point, index) => {
            const before = route[index]
            // Segments are vertical or horizontal
            expect(point.x === before.x || point.y === before.y).toBe(true)
            // Comes no closer than 3px to the gap edges, except for the from and to cards.
            // Each expect is expensive, so it is not called per card.
            const near = cards.filter(
              (rect) => !own.includes(rect) && crosses(before, point, rect, 3),
            )
            expect(near).toEqual([])
            // Does not pass outside the map
            expect(point.y).toBeGreaterThanOrEqual(0)
            expect(point.y).toBeLessThanOrEqual(layout.height)
          })
          // The last segment is horizontal and ends short of the to edge by the arrowhead
          const last = route[route.length - 1]
          const beforeLast = route[route.length - 2]
          const rightward = columnIndex(to) > columnIndex(from)
          const y2 = to.y + to.height / 2 + shift
          expect(beforeLast.y).toBe(y2)
          expect(last).toEqual({
            x: rightward ? to.x - ARROW_LENGTH : to.x + to.width + ARROW_LENGTH,
            y: y2,
          })
          // The drawn path starts and ends at the same points. The rounded corner points are also
          // on the polyline.
          const d = edgePath(from, to, shift, layout, offset)
          expect(d.startsWith(`M ${route[0].x} ${route[0].y} `)).toBe(true)
          expect(d.endsWith(`L ${last.x} ${last.y}`)).toBe(true)
          const numbers = (d.match(/-?[\d.]+/g) ?? []).map(Number)
          const off: Point[] = []
          for (let index = 0; index < numbers.length; index += 2) {
            const [x, y] = [numbers[index], numbers[index + 1]]
            const onRoute = route
              .slice(1)
              .some(
                (point, at) =>
                  x >= Math.min(point.x, route[at].x) &&
                  x <= Math.max(point.x, route[at].x) &&
                  y >= Math.min(point.y, route[at].y) &&
                  y <= Math.max(point.y, route[at].y),
              )
            if (!onRoute) off.push({ x, y })
          }
          expect(off).toEqual([])
          checked += 1
        }
      }
    }
  }
  // Both rightward and leftward were checked with many pairs
  expect(checked).toBeGreaterThan(1000)
})

it("changing offset shifts the crossing height in middle columns and the position between columns by that amount", () => {
  const [layout] = farLayouts
  const from = headerOf(layout.columns[0][0])
  const to = headerOf(layout.columns[layout.columns.length - 1][0])
  const crossingsOf = (offset: number) => {
    const route = edgeRoute(from, to, 0, layout, offset)
    if (!route) throw new Error("route is missing")
    return route
  }
  const [first, second, third] = [0, 3, -3].map(crossingsOf)
  expect(first).toHaveLength(second.length)
  // Corner points are at positions differing by offset
  expect(second.slice(1, -1).map((point) => point.x - 3)).toEqual(
    first.slice(1, -1).map((point) => point.x),
  )
  expect(third.slice(1, -1).map((point) => point.x + 3)).toEqual(
    first.slice(1, -1).map((point) => point.x),
  )
  // The heights at which the middle columns are crossed (corners after leaving the start height and
  // before entering the end height) also shift by 3px
  const crossings = (route: Point[]) =>
    route.slice(2, -2).map((point) => point.y)
  expect(crossings(first).length).toBeGreaterThan(0)
  expect(crossings(second).map((y) => y - 3)).toEqual(crossings(first))
  expect(crossings(third).map((y) => y + 3)).toEqual(crossings(first))
  // The start and end heights are not changed by offset
  expect(second[0]).toEqual(first[0])
  expect(second[second.length - 1]).toEqual(first[first.length - 1])
})

it("arrows with the same offset run down the first column gap at the same position even to different targets (one trunk)", () => {
  const [layout] = farLayouts
  const from = headerOf(layout.columns[0][0])
  const last = layout.columns[layout.columns.length - 1]
  const [a, b] = [last[0], last[last.length - 1]].map(headerOf)
  const routeOf = (to: Rect) => {
    const route = edgeRoute(from, to, -4, layout, 3)
    if (!route) throw new Error("route is missing")
    return route
  }
  const [toA, toB] = [routeOf(a), routeOf(b)]
  // The start and the corner entering the first column gap are the same
  expect(toB[0]).toEqual(toA[0])
  expect(toB[1].x).toBe(toA[1].x)
})

it("reverse draws the same line backwards (start and end swap, the points passed are the same)", () => {
  const [layout] = farLayouts
  const left = headerOf(layout.columns[0][0])
  const far = headerOf(layout.columns[layout.columns.length - 1][0])
  const next = headerOf(layout.columns[1][0])
  const pointsOf = (d: string) => {
    const numbers = (d.match(/-?[\d.]+/g) ?? []).map(Number)
    return numbers.flatMap((value, index) =>
      index % 2 === 0 ? [[value, numbers[index + 1]]] : [],
    )
  }
  const ends = (d: string) => {
    const numbers = (d.match(/-?[\d.]+/g) ?? []).map(Number)
    return {
      start: numbers.slice(0, 2),
      end: numbers.slice(-2),
      points: numbers.length,
    }
  }
  for (const [from, to] of [
    [left, far],
    [far, left],
    [left, next],
    [left, left],
  ]) {
    const forward = ends(edgePath(from, to, 4, layout, -3))
    const backward = ends(edgePath(from, to, 4, layout, -3, true))
    expect(backward.start).toEqual(forward.end)
    expect(backward.end).toEqual(forward.start)
    expect(backward.points).toBe(forward.points)
    // The sequence of points (curve control points, corner rounding points) is exactly reversed
    // (the same shape traced backwards)
    expect(pointsOf(edgePath(from, to, 4, layout, -3, true))).toEqual(
      pointsOf(edgePath(from, to, 4, layout, -3)).reverse(),
    )
  }
  // The polyline is the same as the reversed sequence of corner points
  const route = edgeRoute(left, far, 4, layout, -3)
  if (!route) throw new Error("route is missing")
  const numbers = (
    edgePath(left, far, 4, layout, -3, true).match(/-?[\d.]+/g) ?? []
  ).map(Number)
  expect(numbers.slice(0, 2)).toEqual([
    route[route.length - 1].x,
    route[route.length - 1].y,
  ])
})

it("arrows to the same and adjacent columns stay curves even when a layout is passed", () => {
  const [layout] = farLayouts
  const left = headerOf(layout.columns[0][0])
  const next = headerOf(layout.columns[1][0])
  expect(edgeRoute(left, next, 0, layout)).toBeNull()
  expect(edgePath(left, next, 0, layout)).toBe(
    edgePath(left, next, 0, NO_CARDS),
  )
  expect(edgePath(left, next, 0, layout)).toContain(" C ")
})
