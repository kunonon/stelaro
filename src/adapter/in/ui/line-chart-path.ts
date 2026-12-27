export interface ChartPoint {
  at: number
  value: number
}

// The SVG path of a line connecting consecutive points. Places spaced wider than gap are not
// connected. A lone point is made a short horizontal line so it is visible.
export function linePath(
  points: readonly ChartPoint[],
  gap: number,
  x: (at: number) => number,
  y: (value: number) => number,
): string {
  let path = ""
  points.forEach(({ at, value }, index) => {
    const before = points[index - 1]
    const after = points[index + 1]
    const joined = before !== undefined && at - before.at <= gap
    path += `${joined ? "L" : "M"}${x(at).toFixed(2)} ${y(value).toFixed(2)}`
    if (!joined && !(after && after.at - at <= gap)) path += "h0.4"
  })
  return path
}

// The point nearest to at. If farther than gap, there is no value at that time.
export function nearest(
  points: readonly ChartPoint[],
  at: number,
  gap: number,
): ChartPoint | null {
  let found: ChartPoint | null = null
  for (const point of points)
    if (!found || Math.abs(point.at - at) < Math.abs(found.at - at))
      found = point
  return found && Math.abs(found.at - at) <= gap ? found : null
}
