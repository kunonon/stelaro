import { expect, it } from "vitest"
import {
  carriedVelocity,
  carryWindow,
  flowDuration,
  flowPose,
  frameStep,
  GLOW_STEPS,
  type Glow,
  layerOpacity,
  NO_GLOW,
  nextGlow,
  OVERHANG,
  outlineTrack,
  paintDots,
  paintGlow,
  paintOutline,
  restingWindow,
  tabOutline,
  toneAt,
  touchedBumps,
} from "@/adapter/in/components/tab-outline"
import { TAB_GAP } from "@/adapter/in/components/tab-strip"

const A = { id: "a", left: 8, right: 228 }
const B = { id: "b", left: 232, right: 452 }
const C = { id: "c", left: 700, right: 800 }

// The whole flow, advanced at 1/60 second per frame
function flowOf(
  from: typeof A,
  to: typeof A,
  initial: { start: number; end: number } | null = null,
) {
  const track = outlineTrack([from, to])
  const start = restingWindow(track, from.id)
  const goal = restingWindow(track, to.id)
  const duration = flowDuration(start, goal)
  // light is the brightness of the dot of light
  const pose = (t: number, light = 0) =>
    flowPose(start, goal, t, duration, initial, light)
  const frames = Math.ceil(duration / (1000 / 60))
  const poses = Array.from({ length: frames + 1 }, (_, frame) =>
    pose(frame / frames),
  )
  return { start, goal, duration, pose, poses }
}

it.each([
  ["right neighbor", A, B],
  ["left neighbor", B, A],
  ["distant tab on the right", A, C],
  ["distant tab on the left", C, A],
])(
  "the line flows %s without backtracking and stops at its outline; the tail blur is longer than one frame's move",
  (_, from, to) => {
    const { start, goal, poses } = flowOf(from, to)
    for (const key of ["start", "end", "startFade", "endFade"] as const)
      expect(poses[0].range[key]).toBeCloseTo(start[key], 0)
    const last = poses[poses.length - 1]
    for (const key of ["start", "end", "startFade", "endFade"] as const)
      expect(last.range[key]).toBeCloseTo(goal[key])
    expect(last.velocity).toEqual({ start: 0, end: 0 })
    const sign = from.left < to.left ? 1 : -1
    const tail = sign > 0 ? "start" : "end"
    for (let frame = 1; frame < poses.length; frame += 1) {
      const before = poses[frame - 1].range
      const after = poses[frame].range
      // Neither the tail nor the faded far tip (the dot position) moves backwards
      const tip = (range: typeof after) =>
        sign > 0 ? range.end + range.endFade : range.start - range.startFade
      expect((after[tail] - before[tail]) * sign).toBeGreaterThanOrEqual(-0.001)
      expect((tip(after) - tip(before)) * sign).toBeGreaterThanOrEqual(-0.001)
      const fade = tail === "start" ? after.startFade : after.endFade
      expect(Math.abs(after[tail] - before[tail])).toBeLessThan(
        Math.max(fade, 8),
      )
    }
  },
)

it("from rest, starts slowly, is fastest in the middle and arrives slowly", () => {
  const { start, goal, pose } = flowOf(A, B)
  const done = (t: number) =>
    (pose(t).range.end - start.end) / (goal.end - start.end)
  expect(done(0.1)).toBeLessThan(0.03)
  expect(done(0.8)).toBeGreaterThan(0.97)
  const speed = (t: number) => pose(t).velocity.end
  expect(speed(0.44)).toBeGreaterThan(speed(0.15) * 3)
  expect(speed(0.44)).toBeGreaterThan(speed(0.75) * 3)
})

it("changing direction mid-flow keeps the speed continuous, and overshoot in reverse is at most 10% of the distance", () => {
  const moving = { start: 1, end: 1 }
  const onward = flowOf(A, C, moving)
  expect(onward.pose(0).velocity.end).toBeCloseTo(1, 1)
  const back = flowOf(B, A, moving)
  const beyond = Math.max(...back.poses.map((pose) => pose.range.end))
  expect(beyond).toBeGreaterThan(back.start.end)
  expect(beyond - back.start.end).toBeLessThan(
    (back.start.end - back.goal.end) * 0.1,
  )
})

it("reselecting while only the afterglow remains moves with the same acceleration as from rest", () => {
  const { pose } = flowOf(A, B)
  expect(carriedVelocity(pose(0.45))).toEqual(pose(0.45).velocity)
  expect(carriedVelocity(pose(1))).toBeNull()
  expect(carriedVelocity(pose(1.3))).toBeNull()
})

it("the glow lights during fast movement; after stopping it holds briefly, fades gently and spreads over the whole outline", () => {
  const { pose } = flowOf(A, B)
  expect(nextGlow(pose(0), NO_GLOW, 16).level).toBeLessThan(0.1)
  const lit = nextGlow(pose(0.45), NO_GLOW, 16)
  expect(lit.level).toBe(1)
  expect(lit.spread).toBeCloseTo(0)

  // Advance the time after stopping at 16ms per frame
  const after: Glow[] = [lit]
  for (let time = 0; time < 1200; time += 16)
    after.push(nextGlow(pose(1), after[after.length - 1], 16))
  const at = (time: number) => after[Math.round(time / 16)]
  expect(at(80).level).toBeGreaterThan(0.85)
  expect(at(300).level).toBeGreaterThan(0.4)
  expect(at(300).level).toBeLessThan(0.65)
  expect(at(1100).level).toBeLessThan(0.03)
  // The per-frame falloff has no steps
  for (let index = 1; index < after.length; index += 1) {
    const drop = after[index - 1].level - after[index].level
    expect(drop).toBeGreaterThanOrEqual(0)
    expect(drop).toBeLessThan(0.05)
  }
  expect(at(600).spread).toBeGreaterThan(0.8)
  // When it starts moving, it gathers toward the front again
  expect(nextGlow(pose(0.45), at(600), 60).spread).toBeLessThan(
    at(600).spread / 2,
  )
})

it.each([
  ["right", A, B],
  ["left", B, A],
])(
  "light flowing %s is brightest at the head and weakens toward the tail",
  (_, from, to) => {
    const pose = flowOf(from, to).pose(0.45)
    const parts = paintGlow(pose, { level: 1, held: 1, spread: 0 })
    expect(parts).toHaveLength(GLOW_STEPS)
    const brightest = parts.reduce((best, part) =>
      part.opacity > best.opacity ? part : best,
    )
    const [, at, length] = brightest.dash.split(" ").map(Number)
    const head = pose.forward ? pose.range.end : pose.range.start
    expect(Math.abs(at + length / 2 - head)).toBeLessThan(
      Math.max(length * 1.5, 1),
    )
    const alongTail = pose.forward ? [...parts].reverse() : parts
    const from0 = alongTail.indexOf(brightest)
    for (let index = from0 + 1; index < alongTail.length; index += 1)
      expect(alongTail[index].opacity).toBeLessThanOrEqual(
        alongTail[index - 1].opacity,
      )
    // Draws nothing unless lit
    expect(paintGlow(pose, NO_GLOW).every((part) => part.opacity === 0)).toBe(
      true,
    )
  },
)

it.each([
  ["right", A, B],
  ["left", B, A],
])(
  "a line flowing %s is solid to the tip while the dot is lit, and the tip fades as the dot goes out",
  (_, from, to) => {
    const { goal, pose } = flowOf(from, to)
    const moving = pose(0.45, 1)
    const ahead = moving.forward ? "end" : "start"
    // The line does not extend past the dot
    expect(moving.range[`${ahead}Fade`]).toBe(0)
    const lit = nextGlow(moving, NO_GLOW, 16)
    const dots = paintDots(moving, lit)
    for (const { offset } of dots)
      expect(-offset).toBeCloseTo(moving.range[ahead])
    expect(Math.max(...dots.map(({ opacity }) => opacity))).toBeGreaterThan(0.9)

    // Even on arrival it does not fade while the dot is lit. It fades as the dot goes out, and the
    // dot stays at the faded tip.
    expect(pose(1, 1).range[`${ahead}Fade`]).toBe(0)
    expect(pose(1, 0.5).range[`${ahead}Fade`]).toBeCloseTo(
      goal[`${ahead}Fade`] / 2,
    )
    const landed = pose(1)
    const tip =
      ahead === "end" ? goal.end + goal.endFade : goal.start - goal.startFade
    for (const light of [1, 0.5, 0])
      for (const { offset } of paintDots(pose(1, light), lit))
        expect(-offset).toBeCloseTo(tip)
    expect(landed.range[`${ahead}Fade`]).toBeCloseTo(goal[`${ahead}Fade`])
    let glow = lit
    for (let time = 0; time < 250; time += 16) glow = nextGlow(landed, glow, 16)
    // The dot is almost gone while the line still glows
    expect(glow.level).toBeGreaterThan(0.5)
    for (const { opacity } of paintDots(landed, glow))
      expect(opacity).toBeLessThan(0.1)
    for (let time = 0; time < 750; time += 16) glow = nextGlow(landed, glow, 16)
    for (const { opacity } of paintDots(landed, glow))
      expect(opacity).toBeLessThan(0.01)
  },
)

it("holds the movement when a frame drops, advancing without holding only during the nearly still start", () => {
  expect(frameStep(0, 16, 400)).toBe(16)
  // The start (up to 18% of 400ms) also advances the dropped time
  expect(frameStep(0, 80, 400)).toBe(80)
  expect(frameStep(0, 1000, 400)).toBeLessThan(110)
  expect(frameStep(200, 80, 400)).toBe(24)
  expect(frameStep(200, -5, 400)).toBe(0)
})

it("at normal spacing, the resting line's fading end does not overlap the neighboring tab's base curve", () => {
  const next = { id: "n", left: A.right + TAB_GAP, right: 500 }
  const track = outlineTrack([A, next])
  // The distance along the bottom line to the start of the neighbor's base curve
  const room = track.bumps[1].start - track.bumps[0].end
  expect(restingWindow(track, "a").endFade).toBeLessThanOrEqual(room)
  expect(OVERHANG).toBeLessThan(TAB_GAP)
})

it("a just-opened tab of width 0 is drawn at a width that fits the corner radius", () => {
  const track = outlineTrack([A, { id: "n", left: 232, right: 232 }])
  const opened = track.bumps[1]
  expect(opened.right - opened.left).toBeGreaterThanOrEqual(16)
  const { start, end } = restingWindow(track, "n")
  expect(end).toBeGreaterThan(start)
})

it("the visible range stays at the same place on the same tab even when the path is redrawn", () => {
  const before = outlineTrack([A, B])
  // The previous tab shrinks and the tab to the right moves left
  const after = outlineTrack([
    { ...A, right: 180 },
    { ...B, left: 184, right: 360 },
  ])
  const rest = restingWindow(before, "a")
  expect(carryWindow(before, rest, after)).toMatchObject({
    start: after.bumps[0].start,
    end: after.bumps[0].end,
  })

  // While flowing, add a third tab to the path
  const half = flowPose(
    rest,
    restingWindow(before, "b"),
    0.5,
    400,
    null,
    0,
  ).range
  const wider = outlineTrack([A, B, C])
  const carried = carryWindow(before, half, wider)
  expect(carried.start - wider.bumps[0].start).toBeCloseTo(
    half.start - before.bumps[0].start,
  )
  expect(carried.end).toBeGreaterThan(carried.start)
  // Even if a tab not in the previous path is added on the left, the position on the bottom line
  // carries over by horizontal position
  const far = outlineTrack([A, C])
  const between = { start: far.bumps[0].end + 40, end: far.bumps[0].end + 60 }
  const onLine = carryWindow(far, { ...rest, ...between }, outlineTrack([C]))
  expect(onLine.end - onLine.start).toBeLessThanOrEqual(20)
})

it("keeps only the tabs covered by the visible range in the continuing path", () => {
  const track = outlineTrack([A, B, C])
  const ids = (id: string) =>
    touchedBumps(track, restingWindow(track, id)).map((bump) => bump.id)
  expect(ids("c")).toEqual(["c"])
  expect(ids("a")).toContain("a")
  expect(ids("a")).not.toContain("c")
})

it("when a base overlaps a neighbor, keeps the fading end on the bottom line, also on the folded side", () => {
  const track = outlineTrack([A, B])
  const { fades, feet } = paintOutline(track, restingWindow(track, "a"))
  expect(fades).toEqual([
    { id: "a", before: 0, after: 1 },
    { id: "b", before: 0, after: 0 },
  ])
  expect(feet.map((foot) => foot.opacity)).toEqual([1, 0])
})

it("the selected tab's gray outline is drawn at once and its background darkens; the previous tab's both vanish by arrival", () => {
  const hidden = { outline: 0, fill: 0 }
  const full = { outline: 1, fill: 1 }
  expect(toneAt(hidden, true, 0)).toEqual({ outline: 1, fill: 0 })
  expect(toneAt(hidden, true, 0.3).fill).toBeCloseTo(0.5)
  expect(toneAt(hidden, true, 1)).toEqual(full)
  expect(toneAt(full, false, 0)).toEqual(full)
  expect(toneAt(full, false, 0.3).fill).toBeCloseTo(0.5)
  expect(toneAt(full, false, 1)).toEqual(hidden)
})

it("the gray outline starts and ends at the bottom line height, from the left base curve end to the right end", () => {
  const d = tabOutline(A)
  expect(d.startsWith(`M${A.left - 7} 31.5`)).toBe(true)
  expect(d.endsWith(`${A.right + 7} 31.5`)).toBe(true)
})

it("the line body and fading segments abut without overlap, thinner outward (overlap would thicken curve edges)", () => {
  const track = outlineTrack([A, B])
  const range = { start: 100, end: 200, startFade: 48, endFade: 24 }
  const segments = paintOutline(track, range).dashes.flatMap((dash, layer) => {
    const [, ...lengths] = dash.split(" ").map(Number)
    const found: { from: number; to: number; opacity: number }[] = []
    let at = 0
    // Gaps and lines alternate, ending with a gap of all the rest
    for (let index = 0; index + 1 < lengths.length; index += 2) {
      const from = at + lengths[index]
      at = from + lengths[index + 1]
      found.push({ from, to: at, opacity: layerOpacity(layer) })
    }
    return found
  })
  segments.sort((a, b) => a.from - b.from)
  expect(segments[0].from).toBeCloseTo(52)
  expect(segments[segments.length - 1].to).toBeCloseTo(224)
  const solid = segments.findIndex((segment) => segment.opacity === 1)
  for (let index = 1; index < segments.length; index += 1) {
    expect(segments[index].from).toBeCloseTo(segments[index - 1].to, 1)
    expect(
      Math.sign(segments[index].opacity - segments[index - 1].opacity),
    ).toBe(index <= solid ? 1 : -1)
  }
})
