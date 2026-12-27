// The calculation that, when the selected tab changes, flows the selected tab's outline line from
// the previous tab to the next. Uses neither React nor the DOM.
//
// It builds one path (track) that joins the tab outlines with the bottom line, and moves a visible
// range (window) along it.
// Only the line flows; the tab background changes its intensity in place (painting it from the edge
// together with the line would make the eye follow two movements).

// Dimensions (px) matching the resting line (LINE and EDGE_FADE of TabBar). The line is 1px thick,
// measured at its center.
const TAB_HEIGHT = 32
const BASE = TAB_HEIGHT - 0.5
// Radius of the corner and base curves, and the length of a quarter circle
const RADIUS = 7.5
const ARC = (RADIUS * Math.PI) / 2
// Length of the left and right vertical lines
const SIDE = BASE - 0.5 - 2 * RADIUS
// How far the end of the base curve extends outside the tab's left and right edges, and the length
// of the fading line beyond it
const FLARE = 7
const FADE = 14
// How far the line extends outside the tab's left and right edges
export const OVERHANG = FLARE + FADE
// The amount added to the fading length of the line's tail while moving: the time (ms) multiplied
// by the speed (px/ms).
// The faster a part moves, the longer it blurs, so frames do not jump and speed is visible. The
// head ends with the dot of light.
const TAIL_BLUR_MS = 40
const STRETCH = 120
// Length of bottom line added to both ends of the path. The longest fading end fits.
const LEAD = FADE + STRETCH + 4
// Delay of the tail relative to the head (as a fraction of the whole movement). A larger value
// makes two tabs look enclosed at once.
const LAG = 0.12
// Strength of easing. The larger it is, the slower the start, the faster the middle and the slower
// the arrival.
const EASE_POWER = 2.4
// The head speed (px/ms) at which the glow is strongest
const FULL_GLOW_SPEED = 1.3
// How fast (ms) the light lingers and fades after slowing down. The larger, the slower the fade.
// It halves about 1.7 times this after stopping and becomes invisible about 5.5 times after.
const GLOW_FADE_MS = 180
// How fast (ms) the light gathered at the head spreads over the whole outline after stopping, and
// gathers to the head on starting to move
const GLOW_SPREAD_MS = 260
const GLOW_GATHER_MS = 60
// Length of the light tail: the length (px) when nearly stopped, the time (ms) multiplied by speed,
// and the maximum (px)
const GLOW_LENGTH = 40
const GLOW_TAIL_MS = 55
const GLOW_MAX_LENGTH = 240
// Brightness of the whole line away from the light tail (with the head as 1)
const GLOW_FLOOR = 0.22
// Brightness of the whole line when fully spread
const GLOW_SPREAD_FLOOR = 0.6
// Number of divisions of the light. The intensity changes per division, decaying from head to tail.
// The fading part beyond the head is short, so it is divided more finely than the tail (if coarse,
// the tip looks stepped and broken).
const GLOW_TAIL_STEPS = 20
const GLOW_TIP_STEPS = 8
export const GLOW_STEPS = GLOW_TAIL_STEPS + GLOW_TIP_STEPS
// The dots of light at the tip of the line. Circles of different diameters (px) are layered so that
// the center is brighter.
export const GLOW_DOTS = [
  { size: 14, opacity: 0.05 },
  { size: 11.5, opacity: 0.08 },
  { size: 9, opacity: 0.14 },
  { size: 6.5, opacity: 0.3 },
  { size: 4, opacity: 1 },
] as const
// How fast the dot goes out. A power of the line's afterglow; the larger, the faster it vanishes
// without afterglow.
const GLOW_DOT_FADE = 2
// How far the light extends beyond the outline's end (OVERHANG): the radius of a dot stopped at the
// end
export const GLOW_OVERHANG = OVERHANG + GLOW_DOTS[0].size / 2
// Light weaker than this is considered gone
export const GLOW_END = 0.02
// Length (px) over which the remainder of the base (foot) appears and disappears at the seam with a
// neighboring tab
const FOOT = 20

// Number of divisions of the fading parts at both ends
const FADE_STEPS = 12
// Number of paths drawing the line. The 0th is the visible range itself, and the rest are the
// fading segments at both ends.
// They are laid side by side without overlap. Overlapping them darkens the antialiasing at curve
// edges, so the line looks thicker only while flowing.
export const OUTLINE_LAYERS = 1 + FADE_STEPS
export const layerOpacity = (layer: number) =>
  layer === 0 ? 1 : 1 - (layer - 0.5) / FADE_STEPS
// Maximum time (ms) advanced per frame. When a frame drops because the content re-renders, the
// movement waits instead of skipping.
const MAX_FRAME_MS = 24
// The fraction of the start during which it barely moves. No cap during this period.
// Frames drop easily right after selection due to content re-rendering, and waiting would make the
// start feel sluggish after the press.
const LEAD_IN = 0.18

// Time (ms) to advance by the next frame. past is elapsed, gap is the actual time since the
// previous frame.
export function frameStep(past: number, gap: number, duration: number): number {
  const free = Math.max(0, duration * LEAD_IN - past)
  return Math.max(0, Math.min(gap, free + MAX_FRAME_MS))
}

// A tab with an outline. left and right are in the strip's content coordinates.
export interface Bump {
  id: string
  left: number
  right: number
}

// The visible range on the path. startFade and endFade are the fading lengths outside it.
export interface OutlineWindow {
  start: number
  end: number
  startFade: number
  endFade: number
}

interface TrackBump extends Bump {
  // Start and end of the outline on the path
  start: number
  end: number
  // The side whose base overlaps a neighbor's and folds back mid-curve. foot is the rest of the
  // curve after the fold.
  footBefore: string | null
  footAfter: string | null
}

export interface OutlineTrack {
  // The path (strip content coordinates)
  d: string
  bumps: TrackBump[]
}

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const lerp = (from: number, to: number, t: number) => from + (to - from) * t

const arc = (sweep: 0 | 1, x: number, y: number) =>
  `A${RADIUS} ${RADIUS} 0 0 ${sweep} ${x} ${y}`
// Up the left base curve, along the top edge, to just before the right base
const overTab = ({ left, right }: Bump) =>
  [
    arc(0, left + 0.5, BASE - RADIUS),
    `V${0.5 + RADIUS}`,
    arc(1, left + 0.5 + RADIUS, 0.5),
    `H${right - 0.5 - RADIUS}`,
    arc(1, right - 0.5, 0.5 + RADIUS),
    `V${BASE - RADIUS}`,
  ].join("")

// A just-opened tab expands from width 0. While narrower than the width that fits the corner
// radius, it is drawn at that width.
const widened = (bump: Bump): Bump => ({
  ...bump,
  right: Math.max(bump.right, bump.left + 2 * RADIUS + 2),
})

// The outline of one tab. Drawn on the just-selected tab in the same gray as the bottom line.
export function tabOutline(tab: Bump): string {
  const bump = widened(tab)
  return `M${bump.left - FLARE} ${BASE}${overTab(bump)}${arc(0, bump.right + FLARE, BASE)}`
}

// Per-tab intensity while flowing. outline is the gray outline, fill is the background.
export interface TabTone {
  outline: number
  fill: number
}

// Intensity at elapsed fraction t. start is the intensity at the start of the flow.
// The selected tab draws its gray outline at once and darkens its background in place.
// The previous tab lightens its background in place, and its gray outline follows the line's tail
// leaving and disappears on arrival.
export function toneAt(start: TabTone, selected: boolean, t: number): TabTone {
  const fade = clamp(t / 0.6)
  return selected
    ? { outline: 1, fill: lerp(start.fill, 1, fade) }
    : {
        outline: start.outline * (1 - clamp((t - 0.3) / 0.7)),
        fill: start.fill * (1 - fade),
      }
}

// The point where the base curves of two adjacent tabs cross. null if they do not overlap.
function crossing(before: Bump | undefined, after: Bump | undefined) {
  if (!before || !after || after.left - before.right >= 2 * FLARE) return null
  const x = (before.right + after.left) / 2
  // The angle from the vertical end of the curve to the crossing point
  const turn = Math.acos(clamp((before.right + FLARE - x) / RADIUS))
  return { x, y: BASE - RADIUS + RADIUS * Math.sin(turn), arc: RADIUS * turn }
}

export function outlineTrack(bumps: readonly Bump[]): OutlineTrack {
  const sorted = bumps.map(widened).sort((a, b) => a.left - b.left)
  const last = sorted[sorted.length - 1]
  const parts = [`M${sorted[0].left - FLARE - LEAD} ${BASE}`]
  const placed: TrackBump[] = []
  sorted.forEach((bump, index) => {
    const previous = sorted[index - 1]
    const before = crossing(previous, bump)
    const after = crossing(bump, sorted[index + 1])
    if (!before) parts.push(`H${bump.left - FLARE}`)
    parts.push(
      overTab(bump),
      after ? arc(0, after.x, after.y) : arc(0, bump.right + FLARE, BASE),
    )
    const start = previous
      ? placed[index - 1].end +
        (before ? 0 : bump.left - previous.right - 2 * FLARE)
      : LEAD
    const rise = (before?.arc ?? ARC) + SIDE + ARC
    const fall = ARC + SIDE + (after?.arc ?? ARC)
    placed.push({
      ...bump,
      start,
      end: start + rise + (bump.right - bump.left - 1 - 2 * RADIUS) + fall,
      footBefore: before
        ? `M${before.x} ${before.y}${arc(1, bump.left - FLARE, BASE)}`
        : null,
      footAfter: after
        ? `M${after.x} ${after.y}${arc(0, bump.right + FLARE, BASE)}`
        : null,
    })
  })
  parts.push(`H${last.right + FLARE + LEAD}`)
  return { d: parts.join(""), bumps: placed }
}

const bumpOf = (track: OutlineTrack, id: string) =>
  track.bumps.find((bump) => bump.id === id)

// The range when stopped on that tab's outline. The folded side has no bottom line continuing, so
// it does not fade.
export function restingWindow(track: OutlineTrack, id: string): OutlineWindow {
  const bump = bumpOf(track, id) ?? track.bumps[0]
  return {
    start: bump.start,
    end: bump.end,
    startFade: bump.footBefore === null ? FADE : 0,
    endFade: bump.footAfter === null ? FADE : 0,
  }
}

// The tabs covered by the visible range
export function touchedBumps(track: OutlineTrack, range: OutlineWindow) {
  return track.bumps.filter(
    (bump) =>
      bump.end > range.start - range.startFade &&
      bump.start < range.end + range.endFade,
  )
}

// When the path is redrawn (tabs moved, or another tab was selected mid-flow), moves the visible
// range to the same place on the new path
export function carryWindow(
  from: OutlineTrack,
  range: OutlineWindow,
  to: OutlineTrack,
): OutlineWindow {
  const carry = (at: number) => {
    const on = from.bumps.find((bump) => at >= bump.start && at <= bump.end)
    const same = on && bumpOf(to, on.id)
    if (on && same)
      return lerp(same.start, same.end, (at - on.start) / (on.end - on.start))
    // On the bottom line. Moved by horizontal position.
    const next = from.bumps.find((bump) => at < bump.start)
    const last = from.bumps[from.bumps.length - 1]
    const x = next
      ? next.left - FLARE - (next.start - at)
      : last.right + FLARE + (at - last.end)
    const under = to.bumps.find((bump) => x <= bump.right + FLARE)
    if (!under) {
      const end = to.bumps[to.bumps.length - 1]
      return end.end + (x - end.right - FLARE)
    }
    const inside = x - (under.left - FLARE)
    if (inside < 0) return Math.max(0, under.start + inside)
    const width = under.right - under.left + 2 * FLARE
    return lerp(under.start, under.end, inside / width)
  }
  return { ...range, start: carry(range.start), end: carry(range.end) }
}

// Flow duration (ms). Longer for farther, but kept to a length that does not make the user wait.
export function flowDuration(from: OutlineWindow, to: OutlineWindow): number {
  const distance = Math.max(
    Math.abs(to.start - from.start),
    Math.abs(to.end - from.end),
  )
  return Math.min(480, 300 + distance * 0.17)
}

// Speeds of both ends of the visible range (px/ms, rightward positive)
export interface Velocity {
  start: number
  end: number
}

export interface FlowPose {
  range: OutlineWindow
  velocity: Velocity
  // Whether it is flowing rightward (the right end is the head)
  forward: boolean
}

const easeInOut = (t: number) => {
  const x = clamp(t)
  const half = 2 ** (EASE_POWER - 1)
  return x < 0.5 ? half * x ** EASE_POWER : 1 - half * (1 - x) ** EASE_POWER
}

// The visible range and speed at elapsed fraction t.
// From rest, it starts slowly and arrives slowly.
// From mid-flow (initial is the speed then), it continues at that speed and arrives slowly.
export function flowPose(
  from: OutlineWindow,
  to: OutlineWindow,
  t: number,
  duration: number,
  initial: Velocity | null,
  light: number,
): FlowPose {
  const forward = to.start + to.end >= from.start + from.end
  const leads = (side: "start" | "end") => (side === "end") === forward
  // The head is moved by the position of the faded far tip. The dot of light stays on the tip and
  // travels to the stopping point.
  const tipOf = (range: OutlineWindow, side: "start" | "end") => {
    if (!leads(side)) return range[side]
    return side === "end"
      ? range.end + range.endFade
      : range.start - range.startFade
  }
  const position = (side: "start" | "end", at: number) => {
    const origin = tipOf(from, side)
    const distance = tipOf(to, side) - origin
    if (!initial) {
      // The head leaves first, and the tail follows a little behind
      const delay = leads(side) ? 0 : LAG
      return origin + distance * easeInOut((at - delay) / (1 - LAG))
    }
    const x = clamp(at)
    // A cubic curve that carries over the initial speed. Limited according to distance so it does
    // not overshoot.
    const reach = initial[side] * duration
    const limit = Math.abs(distance) * (reach * distance >= 0 ? 3 : 0.6)
    const push = Math.max(-limit, Math.min(limit, reach))
    return origin + distance * x * x * (3 - 2 * x) + push * x * (1 - x) ** 2
  }
  const speed = (side: "start" | "end") => {
    if (t >= 1) return 0
    const before = Math.max(0, t - 0.01)
    const after = Math.min(1, t + 0.01)
    return (
      (position(side, after) - position(side, before)) /
      ((after - before) * duration)
    )
  }
  const velocity = { start: speed("start"), end: speed("end") }
  const fade = (side: "start" | "end") => {
    const resting = lerp(from[`${side}Fade`], to[`${side}Fade`], clamp(t))
    const pace = Math.abs(velocity[side])
    // The head does not fade while the dot is lit, and fades as the dot goes out.
    // Right after a direction change, the long faded part on the former tail side is shortened over
    // a little while.
    return leads(side)
      ? resting * (1 - light * clamp(t * 5))
      : resting + Math.min(STRETCH, pace * TAIL_BLUR_MS)
  }
  const startFade = fade("start")
  const endFade = fade("end")
  return {
    range: {
      start: position("start", t) + (forward ? 0 : startFade),
      end: position("end", t) - (forward ? endFade : 0),
      startFade,
      endFade,
    },
    velocity,
    forward,
  }
}

// The speed to carry over when changing direction midway. null if nearly stopped, such as when only
// the afterglow remains after arrival (move with the distinct easing from rest).
export function carriedVelocity({ velocity }: FlowPose): Velocity | null {
  const speed = Math.max(Math.abs(velocity.start), Math.abs(velocity.end))
  return speed < 0.2 ? null : velocity
}

const headSpeed = ({ velocity, forward }: FlowPose) =>
  Math.abs(forward ? velocity.end : velocity.start)

// The state of the light. level is its intensity (0 to 1), held is the remaining brightness that
// level follows, and spread is how far the light gathered at the head has spread over the whole
// outline.
export interface Glow {
  level: number
  held: number
  spread: number
}
export const NO_GLOW: Glow = { level: 0, held: 0, spread: 0 }

// The light's state for the next frame. elapsed is the time (ms) since the previous frame.
// It lights up with the head speed. When slowing, it keeps its brightness briefly and then fades
// gently (the remaining brightness is followed in two stages, so the fade does not drop sharply at
// the start). While fading, it spreads over the whole outline.
export function nextGlow(pose: FlowPose, glow: Glow, elapsed: number): Glow {
  const lit = clamp(headSpeed(pose) / FULL_GLOW_SPEED)
  const toward = (from: number, to: number, time: number) =>
    to + (from - to) * Math.exp(-elapsed / time)
  const held = Math.max(lit, toward(glow.held, 0, GLOW_FADE_MS))
  const target = 1 - lit
  return {
    held,
    level: Math.max(lit, toward(glow.level, held, GLOW_FADE_MS)),
    spread: toward(
      glow.spread,
      target,
      target > glow.spread ? GLOW_SPREAD_MS : GLOW_GATHER_MS,
    ),
  }
}

// How the light is drawn. Divides the visible range into GLOW_STEPS and returns stroke-dasharray
// and intensity per division.
// The head is brightest and weakens toward the tail. At the ends of the line it fades with the
// line.
export function paintGlow(pose: FlowPose, { level, spread }: Glow) {
  const floor = lerp(GLOW_FLOOR, GLOW_SPREAD_FLOOR, spread)
  const { start, end, startFade, endFade } = pose.range
  const first = Math.max(0, start - startFade)
  const last = Math.max(first, end + endFade)
  const head = Math.min(last, Math.max(first, pose.forward ? end : start))
  const length = Math.min(
    GLOW_MAX_LENGTH,
    GLOW_LENGTH + headSpeed(pose) * GLOW_TAIL_MS,
  )
  const split = (from: number, to: number, count: number) =>
    Array.from({ length: count }, (_, index) => ({
      from: lerp(from, to, index / count),
      to: lerp(from, to, (index + 1) / count),
    }))
  const parts = pose.forward
    ? [
        ...split(first, head, GLOW_TAIL_STEPS),
        ...split(head, last, GLOW_TIP_STEPS),
      ]
    : [
        ...split(first, head, GLOW_TIP_STEPS),
        ...split(head, last, GLOW_TAIL_STEPS),
      ]
  return parts.map(({ from, to }) => {
    const middle = (from + to) / 2
    const behind = pose.forward ? head - middle : middle - head
    const tail = clamp(1 - Math.max(0, behind) / length) ** 1.6
    return {
      dash: `0 ${from.toFixed(2)} ${(to - from).toFixed(2)} 99999`,
      opacity:
        level * strengthAt(pose.range, middle) * (floor + (1 - floor) * tail),
    }
  })
}

// Brightness of the dot of light at the tip (0 to 1). As the light spreads over the whole outline,
// it vanishes before the line's light.
export const dotLight = ({ level, spread }: Glow) =>
  (level * (1 - spread)) ** GLOW_DOT_FADE

// How the dot of light at the tip is drawn. Returns stroke-dasharray, stroke-dashoffset and
// intensity in the order of GLOW_DOTS.
// A dash of nearly zero length becomes a circle with round caps. It is positioned with offset
// (shifting by the dash pattern would also put a circle at the start of the path).
export function paintDots(pose: FlowPose, glow: Glow) {
  const { start, end, startFade, endFade } = pose.range
  const tip = pose.forward ? end + endFade : start - startFade
  return GLOW_DOTS.map(({ opacity }) => ({
    dash: "0.01 99999",
    offset: -Math.max(0, tip),
    opacity: dotLight(glow) * opacity,
  }))
}

// Line intensity at a position on the path. Fades outside the visible range.
function strengthAt(range: OutlineWindow, at: number): number {
  const { start, end, startFade, endFade } = range
  if (at < start) return clamp(1 - (start - at) / Math.max(startFade, 1))
  if (at > end) return clamp(1 - (at - end) / Math.max(endFade, 1))
  return 1
}

// How one frame of the line is drawn.
// dashes is the stroke-dasharray per path, feet is the remainder of the base at seams, and fades is
// the intensity of the end fading on the bottom line on the folded side of tabs whose base overlaps
// a neighbor (0 on the non-overlapping side).
export function paintOutline(track: OutlineTrack, range: OutlineWindow) {
  const { start, end, startFade, endFade } = range
  const dashes = Array.from({ length: OUTLINE_LAYERS }, (_, layer) => {
    // Fraction of the fading length for the inner and outer edges
    const inner = Math.max(0, layer - 1) / FADE_STEPS
    const outer = layer / FADE_STEPS
    const marks =
      layer === 0
        ? [start, end]
        : [
            start - startFade * outer,
            start - startFade * inner,
            end + endFade * inner,
            end + endFade * outer,
          ]
    let at = 0
    const lengths = marks.map((mark) => {
      const length = Math.max(0, mark - at)
      at += length
      return length.toFixed(2)
    })
    return `0 ${lengths.join(" ")} 99999`
  })
  const feet: { d: string; opacity: number }[] = []
  const fades = track.bumps.map((bump) => {
    // The remainder of the base is shown only while the line end covers that base. Hidden when
    // leaving toward the neighboring tab.
    const before =
      strengthAt(range, bump.start + 4) * clamp(1 - (bump.start - start) / FOOT)
    const after =
      strengthAt(range, bump.end - 4) * clamp(1 - (end - bump.end) / FOOT)
    if (bump.footBefore !== null)
      feet.push({ d: bump.footBefore, opacity: before })
    if (bump.footAfter !== null)
      feet.push({ d: bump.footAfter, opacity: after })
    return {
      id: bump.id,
      before: bump.footBefore === null ? 0 : before,
      after: bump.footAfter === null ? 0 : after,
    }
  })
  return { dashes, feet, fades }
}
