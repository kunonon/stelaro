import { expect, it } from "vitest"
import type { ClusterMapData } from "@/domain/cluster-map"
import {
  failuresFound,
  NO_FAILURE_MEMORY,
  newFailures,
  STEADY_MS,
  watchGaps,
  workloadStates,
} from "@/domain/failure-watch"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

const MINUTE = 60_000
const NONE: ReadonlySet<string> = new Set()

// Lines up standalone Pods as failing (bad) and running (good).
const read = (
  bad: string[],
  good: string[] = [],
  parts: Partial<ClusterMapData> = {},
) =>
  data({
    pods: [
      ...bad.map((name) =>
        mapPod("shop", name, { status: "CrashLoopBackOff", ready: "0/1" }),
      ),
      ...good.map((name) => mapPod("shop", name)),
    ],
    ...parts,
  })

// Has them read in order and returns the names notified in each round.
function watch(
  reads: [at: number, data: ClusterMapData][],
  known: ReadonlySet<string> = NONE,
) {
  let memory = NO_FAILURE_MEMORY
  return reads.map(([at, map]) => {
    const next = newFailures(memory, map, known, at)
    memory = next.memory
    return next.fresh.map(({ name }) => name)
  })
}

it("does not notify failures from the first round, and notifies only failures added later, once", () => {
  expect(
    watch([
      [0, read(["old"], ["web"])],
      [MINUTE, read(["old", "web"])],
      [2 * MINUTE, read(["old", "web"])],
    ]),
  ).toEqual([[], ["web"], []])
})

it("does not notify a failure again until it has stayed settled for 10 minutes", () => {
  const minutes = STEADY_MS / MINUTE
  const steady = (from: number) =>
    Array.from({ length: minutes + 1 }, (_, at): [number, ClusterMapData] => [
      (from + at) * MINUTE,
      read([], ["web"]),
    ])
  // If it crashes partway, the count starts over.
  const flapping = watch([
    [0, read([], ["web"])],
    [MINUTE, read(["web"])],
    [2 * MINUTE, read([], ["web"])],
    [3 * MINUTE, read(["web"])],
  ])
  expect(flapping).toEqual([[], ["web"], [], []])
  const back = watch([
    [0, read([], ["web"])],
    [MINUTE, read(["web"])],
    ...steady(2),
    [(minutes + 3) * MINUTE, read(["web"])],
  ])
  expect(back[back.length - 1]).toEqual(["web"])
})

it("does not count unreadable periods as settled, and treats failures of a kind read for the first time as pre-existing", () => {
  const unread = {
    failed: [{ kind: "Pod", reason: "timeout", partial: false }],
  }
  const gap = Array.from({ length: 12 }, (_, at): [number, ClusterMapData] => [
    (at + 2) * MINUTE,
    data(unread),
  ])
  const seen = watch([
    [0, read([], ["web"])],
    [MINUTE, read(["web"])],
    ...gap,
    [14 * MINUTE, read(["web"])],
  ])
  expect(seen.flat()).toEqual(["web"])
  expect(
    watch([
      [0, data(unread)],
      [MINUTE, read(["web"])],
      [2 * MINUTE, read(["web", "api"])],
    ]),
  ).toEqual([[], [], ["api"]])
})

it("does not notify a known failure while marked, nor right after the mark is removed", () => {
  const [{ id }] = workloadStates(read(["web"]))
  const first = newFailures(
    newFailures(NO_FAILURE_MEMORY, read([], ["web"]), NONE, 0).memory,
    read(["web"]),
    new Set([id]),
    MINUTE,
  )
  expect(first.fresh).toEqual([])
  expect(
    newFailures(first.memory, read(["web"]), NONE, 2 * MINUTE).fresh,
  ).toEqual([])
})

it("combines found failures into one, and writes at most 3 names and the remaining count in the notification", () => {
  const { text, notice } = failuresFound(
    workloadStates(read(["a", "b", "c", "d"])),
    "dev",
  )
  expect(notice).toEqual({
    title: "4 new failures in dev",
    body: "Pod shop/a, Pod shop/b, Pod shop/c, and 1 more",
  })
  expect(text.split("\n")).toHaveLength(4)
})

it("writes only the kinds that are not being watched", () => {
  expect(
    watchGaps({
      failed: [
        { kind: "Job", reason: "forbidden", partial: false },
        { kind: "Service", reason: "forbidden", partial: false },
      ],
      truncated: ["Pod"],
    }),
  ).toBe(
    "Could not read Job: forbidden. Only part of these could be read: Pod.",
  )
})
