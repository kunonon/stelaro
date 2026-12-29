// The map layout. Card and row positions are determined only from the content counts (no screen
// elements are measured).
// The UI draws with the dimensions decided here. Arrows connect these positions.

export const CARD_WIDTH = 340
// Gap between columns. Arrows pass through it (arrows to the adjacent column, arrows looping within
// a column and arrows 2 or more columns apart all stay clear of cards).
export const COLUMN_GAP = 96
// Gap between vertically stacked cards in the same column
export const CARD_GAP = 24
export const HEADER_HEIGHT = 36
export const ROW_HEIGHT = 26
export const CARD_PADDING = 6
// Lower limit of shrinking. Any smaller and Pod dots become hard to tell apart.
export const MIN_SCALE = 0.3
export const MAX_SCALE = 1.5
// Target width-to-height ratio of the map. The column count is chosen so that the whole appears
// largest in a frame of this ratio.
// The frame showing the map is narrowed by the left list and the right panel, so the ratio is
// closer to portrait than the screen's.
const ASPECT = 4 / 3

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

// A card to lay out. id is the key of MapLayout.cards, rows are the keys of rows listed from the
// top.
export interface LayoutCard {
  id: string
  rows: string[]
}

export interface MapLayout {
  width: number
  height: number
  // Cards. The key is the card id (the namespace name for a namespace card, the Application key for
  // an Application card).
  cards: Map<string, Rect>
  // Rows. The key is the row key.
  rows: Map<string, Rect>
  // Cards per column, ordered from the top. Used to decide the height at which arrows to columns 2
  // or more apart cross the columns in between.
  columns: Rect[][]
}

// Lays out the cards. The column count is decided from content alone and does not change with
// screen size or zoom (it is a map, so it keeps its shape when zoomed in or out).
// Chooses the column count at which the whole appears largest in a frame of width-to-height ratio
// ASPECT.
export function layoutMap(cards: LayoutCard[]): MapLayout {
  let best = placeCards(cards, 1)
  for (let columns = 2; columns <= cards.length; columns += 1) {
    // If the width alone exceeds the current best, adding columns will not improve it
    if (columns * (CARD_WIDTH + COLUMN_GAP) - COLUMN_GAP >= extent(best)) break
    const layout = placeCards(cards, columns)
    if (extent(layout) < extent(best)) best = layout
  }
  // Leave a passage as wide as the card gap below the tallest column too, so that every column has
  // a height inside the map (between cards or below the last card) at which arrows to distant
  // columns can cross.
  // It is added after the column count is chosen, so the choice does not change.
  if (cards.length > 0) best.height += CARD_GAP
  return best
}

// The width needed to fit in a frame of width-to-height ratio ASPECT. The smaller it is, the larger
// it can be shown.
const extent = (layout: MapLayout) =>
  Math.max(layout.width, layout.height * ASPECT)

// Lays the cards out in columns columns. Each card goes in the column that is shortest at that
// moment (packing cards of different heights).
function placeCards(cards: LayoutCard[], columns: number): MapLayout {
  const bottoms = new Array<number>(columns).fill(0)
  const layout: MapLayout = {
    width: columns * (CARD_WIDTH + COLUMN_GAP) - COLUMN_GAP,
    height: 0,
    cards: new Map(),
    rows: new Map(),
    columns: Array.from({ length: columns }, () => []),
  }
  for (const card of cards) {
    const column = bottoms.indexOf(Math.min(...bottoms))
    const x = column * (CARD_WIDTH + COLUMN_GAP)
    const y = bottoms[column]
    // A namespace with no rows is a heading-only card
    const height =
      HEADER_HEIGHT +
      (card.rows.length > 0
        ? card.rows.length * ROW_HEIGHT + CARD_PADDING * 2
        : 0)
    const rect = { x, y, width: CARD_WIDTH, height }
    layout.cards.set(card.id, rect)
    layout.columns[column].push(rect)
    card.rows.forEach((key, index) => {
      layout.rows.set(key, {
        x: x + CARD_PADDING,
        y: y + HEADER_HEIGHT + CARD_PADDING + index * ROW_HEIGHT,
        width: CARD_WIDTH - CARD_PADDING * 2,
        height: ROW_HEIGHT,
      })
    })
    bottoms[column] = y + height + CARD_GAP
    layout.height = Math.max(layout.height, y + height)
  }
  return layout
}

// Position of the card heading
export function headerOf(card: Rect): Rect {
  return { ...card, height: HEADER_HEIGHT }
}

// The largest zoom (at most 1) at which the whole fits the viewport. If it does not fit even at the
// lower limit, returns the lower limit.
export function fitScale(
  layout: MapLayout,
  viewport: { width: number; height: number },
): number {
  if (layout.width <= 0 || layout.height <= 0) return 1
  const scale = Math.min(
    viewport.width / layout.width,
    viewport.height / layout.height,
  )
  return Math.min(1, Math.max(MIN_SCALE, scale))
}

// Arrowhead length. The line ends at the arrowhead base, and the arrowhead tip reaches the to edge.
export const ARROW_LENGTH = 11
// Length of the straight part before the arrowhead. Entering the arrowhead while curving makes the
// arrowhead direction look misaligned with the line.
// With a narrow gap, as to an adjacent column, only as much as fits.
const LEAD_IN = 8

// From the start of a column to the start of the next
const COLUMN_PITCH = CARD_WIDTH + COLUMN_GAP
// Radius for rounding polyline corners. Smaller than half a gap.
const CORNER_RADIUS = 6

export interface Point {
  x: number
  y: number
}

// Which column from the left a row or card position is in
const columnOf = (rect: Rect) => Math.round(rect.x / COLUMN_PITCH)

// The path of the arrow from the from edge to the to edge. shift is the vertical offset that keeps
// two arrows in opposite directions from overlapping.
// offset is the amount (px) by which to shift where an arrow to a column 2 or more apart runs
// vertically in the column gap, and the height at which it crosses the columns in between.
// Arrows with the same offset take the same route and overlap into one trunk. Use it within ±9 so
// it does not leave the gap (CARD_GAP).
// reverse draws the same line from to toward from (to align starting points when flowing dots along
// the line).
// Before to, room is left for the arrowhead, and the part before that is straight.
export function edgePath(
  from: Rect,
  to: Rect,
  shift: number,
  layout: MapLayout,
  offset = 0,
  reverse = false,
): string {
  const route = edgeRoute(from, to, shift, layout, offset)
  if (route) return roundedPath(reverse ? [...route].reverse() : route)
  return edgeCurve(from, to, shift, reverse)
}

// The polyline (sequence of corner points) of an arrow to a column 2 or more apart. Arrows to the
// same or adjacent column are connected by a curve, so null.
// The columns in between are crossed in the gaps between cards or below the last card, and it runs
// vertically in the column gaps. It never overlaps a card.
export function edgeRoute(
  from: Rect,
  to: Rect,
  shift: number,
  layout: MapLayout,
  offset = 0,
): Point[] | null {
  const start = columnOf(from)
  const target = columnOf(to)
  if (Math.abs(target - start) < 2) return null
  // 1 moves right, -1 moves left
  const step = target > start ? 1 : -1
  // The x that runs vertically between column column and its neighbor in the direction of travel
  const gapAfter = (column: number) =>
    (step === 1 ? column : column - 1) * COLUMN_PITCH +
    CARD_WIDTH +
    COLUMN_GAP / 2 +
    offset
  const y2 = to.y + to.height / 2 + shift
  let y = from.y + from.height / 2 + shift
  const points: Point[] = [{ x: step === 1 ? from.x + from.width : from.x, y }]
  for (let column = start + step; column !== target; column += step) {
    const x = gapAfter(column - step)
    const crossing = crossingOf(layout.columns[column] ?? [], y, y2) + offset
    points.push({ x, y }, { x, y: crossing })
    y = crossing
  }
  const x = gapAfter(target - step)
  // The line ends at the arrowhead base, and the arrowhead tip reaches the to edge
  const end = (step === 1 ? to.x : to.x + to.width) - step * ARROW_LENGTH
  points.push({ x, y }, { x, y: y2 }, { x: end, y: y2 })
  return withoutStraightCorners(points)
}

// The height at which to cross a column. Of the centers of the gaps between cards and of the
// passage below the last card, choose the one close to both the current height and the to height.
// Above the first card is outside the map, so it is not chosen.
function crossingOf(cards: Rect[], current: number, goal: number): number {
  const candidates = cards.map((card, index) => {
    const next = cards[index + 1]
    const bottom = card.y + card.height
    return next ? (bottom + next.y) / 2 : bottom + CARD_GAP / 2
  })
  // A column with no cards can be crossed at any height
  if (candidates.length === 0) return current
  const cost = (y: number) => Math.abs(y - current) + Math.abs(y - goal)
  return candidates.reduce((best, y) => (cost(y) < cost(best) ? y : best))
}

// Removes repeated identical points and intermediate points on straight runs (keeping only corners
// to round)
function withoutStraightCorners(points: Point[]): Point[] {
  const result: Point[] = []
  for (const point of points) {
    const last = result[result.length - 1]
    if (last && last.x === point.x && last.y === point.y) continue
    const before = result[result.length - 2]
    if (
      before &&
      ((before.x === last.x && last.x === point.x) ||
        (before.y === last.y && last.y === point.y))
    ) {
      result.pop()
    }
    result.push(point)
  }
  return result
}

// Turns the polyline into a path with slightly rounded corners. The radius does not exceed half of
// the lines around the corner (so it does not overlap the neighboring corner's rounding).
function roundedPath(points: Point[]): string {
  const distance = (a: Point, b: Point) =>
    Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
  const parts = [`M ${points[0].x} ${points[0].y}`]
  for (let index = 1; index < points.length - 1; index += 1) {
    const before = points[index - 1]
    const corner = points[index]
    const after = points[index + 1]
    const radius = Math.min(
      CORNER_RADIUS,
      distance(before, corner) / 2,
      distance(corner, after) / 2,
    )
    // The point radius away from the corner toward point
    const toward = (point: Point) => {
      const length = distance(corner, point)
      return {
        x: corner.x + ((point.x - corner.x) * radius) / length,
        y: corner.y + ((point.y - corner.y) * radius) / length,
      }
    }
    const enter = toward(before)
    const leave = toward(after)
    parts.push(
      `L ${enter.x} ${enter.y}`,
      `Q ${corner.x} ${corner.y}, ${leave.x} ${leave.y}`,
    )
  }
  const last = points[points.length - 1]
  parts.push(`L ${last.x} ${last.y}`)
  return parts.join(" ")
}

// An arrow to the same or adjacent column: a curve bulging sideways from the from edge to the to
// edge. With reverse, the same line is drawn backwards.
function edgeCurve(
  from: Rect,
  to: Rect,
  shift: number,
  reverse: boolean,
): string {
  const y1 = from.y + from.height / 2 + shift
  const y2 = to.y + to.height / 2 + shift
  // When the cards are in the same column, loop around the right side
  const sameColumn = Math.abs(from.x - to.x) < CARD_WIDTH / 2
  const rightward = sameColumn || from.x < to.x
  const x1 = rightward ? from.x + from.width : from.x
  const x2 = sameColumn || !rightward ? to.x + to.width : to.x
  // The side it enters to. 1 enters from the right (leftward), -1 enters from the left (rightward).
  const side = sameColumn || !rightward ? 1 : -1
  // End of the line (arrowhead base) and start of the straight part
  const end = x2 + side * ARROW_LENGTH
  // When the columns differ, do not extend the straight part behind the from edge.
  // If the gap is narrower than the arrowhead, end is already behind the from edge, so no straight
  // part is made.
  const lead = sameColumn
    ? LEAD_IN
    : Math.max(0, Math.min(LEAD_IN, side * (x1 - end)))
  const straight = end + side * lead
  // When looping within a column, bulge only half the column gap (clear of adjacent cards and the
  // arrowheads entering them)
  const bend = sameColumn
    ? COLUMN_GAP / 2
    : Math.max(32, Math.abs(straight - x1) / 2)
  const c1 = x1 + (rightward ? bend : -bend)
  // When the columns differ, do not put the second control point behind the from edge. Doing so
  // makes the curve loop to the from side.
  const c2 = sameColumn
    ? straight + side * bend
    : side === -1
      ? Math.max(straight - bend, x1)
      : Math.min(straight + bend, x1)
  return reverse
    ? `M ${end} ${y2} L ${straight} ${y2} C ${c2} ${y2}, ${c1} ${y1}, ${x1} ${y1}`
    : `M ${x1} ${y1} C ${c1} ${y1}, ${c2} ${y2}, ${straight} ${y2} L ${end} ${y2}`
}
