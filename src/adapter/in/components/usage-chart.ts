// The shape of leader lines and labels attached to the large bar of the CPU and memory tip
export type LabelSide = "start" | "middle" | "end"

// Decided from the leader line position (0 to 1 of the bar width). In the left third it extends
// right from the line, in the right third it extends left, and in between it is centered on the
// line. The label does not go outside the tip.
export function labelSide(at: number): LabelSide {
  if (at < 1 / 3) return "start"
  if (at > 2 / 3) return "end"
  return "middle"
}

// Label height (leading-4), length of the sideways bend, and gap between the bend and the label
// (px)
const LABEL_HEIGHT = 16
const STUB = 12
const GAP = 6

export interface CalloutShape {
  side: LabelSide
  // Top and height of the vertical line (px)
  lineTop: number
  lineHeight: number
  // Bends the end of the vertical line sideways toward the label. Drawn only for labels pushed to
  // the edge. toward is the bend direction (right 1, left -1).
  stub: { top: number; toward: 1 | -1 } | null
  // Offset of the label position from the vertical line (px)
  shift: number
}

// The shape of the line from from (px) at position at on the bar to a label placed at top (px).
// A centered label gets a straight line from directly above or below. A straight line to an edge
// label would look attached to the end of the text, so it goes down to mid label height and bends
// sideways (L shape), placing the label slightly away.
export function calloutShape(
  at: number,
  from: number,
  top: number,
): CalloutShape {
  const side = labelSide(at)
  if (side === "middle") {
    const edge = from < top ? top - 2 : top + LABEL_HEIGHT
    return {
      side,
      lineTop: Math.min(from, edge),
      lineHeight: Math.abs(edge - from),
      stub: null,
      shift: 0,
    }
  }
  const middle = top + LABEL_HEIGHT / 2
  const toward = side === "start" ? 1 : -1
  return {
    side,
    lineTop: Math.min(from, middle),
    lineHeight: Math.abs(middle - from) + 1,
    stub: { top: middle, toward },
    shift: toward * (STUB + GAP),
  }
}

export const CALLOUT_STUB = STUB
