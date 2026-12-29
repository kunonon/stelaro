import { expect, it } from "vitest"
import { leaderLine, leadersOf } from "@/domain/leader"

const lease = (name: string, holderIdentity: string, extra = {}) => ({
  key: name,
  name,
  namespace: "shop",
  cells: [],
  object: {
    spec: { holderIdentity, renewTime: "2026-12-23T01:00:00Z", ...extra },
  },
})

it("ties only holders that are the Pod name or start with 'name_'", () => {
  const table = {
    columns: [],
    truncated: false,
    rows: [
      lease("exact", "web-1"),
      lease("suffixed", "web-2_0b1c-22", { leaseTransitions: 3 }),
      lease("longer", "web-10"),
      lease("host", "node-a_0b1c"),
      lease("empty", ""),
    ],
  }
  const leaders = leadersOf(table, new Set(["web-1", "web-2"]))
  expect(leaders.map(({ pod, lease }) => `${pod} ${lease}`)).toEqual([
    "web-1 exact",
    "web-2 suffixed",
  ])

  // The number of changes of leader only when written. Renewal says nothing until read twice.
  expect(leaderLine(leaders[0], null)).toBe("web-1 (Lease exact)")
  expect(leaderLine(leaders[1], "2026-12-23T00:59:58Z")).toBe(
    "web-2 (Lease suffixed), 3 leader changes, renewing",
  )
  expect(leaderLine(leaders[1], leaders[1].renewTime)).toBe(
    "web-2 (Lease suffixed), 3 leader changes, no renewal seen between two reads",
  )
})
