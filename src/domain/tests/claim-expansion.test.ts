import { expect, it } from "vitest"
import {
  claimStage,
  expandBlocker,
  expandChange,
  expandNotes,
  expansionLine,
  expansionOf,
  sizeProblem,
} from "@/domain/claim-expansion"
import type { Check } from "@/domain/references"
import { claimOf } from "@/domain/storage"

type Fields = Record<string, unknown>
const pvc = (requested: string, status: Fields = {}, spec: Fields = {}) => ({
  metadata: { name: "data" },
  spec: {
    storageClassName: "fast",
    resources: { requests: { storage: requested } },
    ...spec,
  },
  status: { phase: "Bound", capacity: { storage: "10Gi" }, ...status },
})
const reported = (storage: string) => ({
  allocatedResourceStatuses: { storage },
})
const condition = (type: string, message = "", status = "True") => ({
  conditions: [{ type, status, message }],
})

it.each([
  ["10Gi", {}, "none"],
  ["20Gi", {}, "requested"],
  ["20Gi", reported("ControllerResizeInProgress"), "controller"],
  ["20Gi", reported("NodeResizePending"), "waiting-for-pod"],
  ["20Gi", reported("NodeResizeInProgress"), "node"],
  // The names in field descriptions and the constant values.
  ["20Gi", reported("ControllerResizeFailed"), "failed"],
  ["20Gi", reported("ControllerResizeInfeasible"), "failed"],
  ["20Gi", reported("NodeResizeFailed"), "failed"],
  ["20Gi", reported("NodeResizeInfeasible"), "failed"],
  ["20Gi", reported("SomethingNew"), "unknown"],
  // The old form with only Condition.
  ["20Gi", condition("Resizing"), "controller"],
  ["20Gi", condition("FileSystemResizePending"), "waiting-for-pod"],
  ["20Gi", condition("ControllerResizeError"), "failed"],
  ["20Gi", condition("NodeResizeError"), "failed"],
  ["20Gi", condition("Resizing", "", "False"), "requested"],
] as const)(
  "the expansion stage of request %s with status %j is %s",
  (requested, status, stage) => {
    expect(expansionOf(pvc(requested, status)).stage).toBe(stage)
  },
)

it("takes the intermediate stage first with the reported failure sentence. Unknown values are shown as is", () => {
  expect(
    expansionOf(
      pvc("20Gi", {
        ...reported("ControllerResizeInProgress"),
        ...condition("ControllerResizeError", "quota exceeded"),
      }),
    ),
  ).toEqual({
    stage: "controller",
    text: "Expanding the volume to 20Gi",
    message: "quota exceeded",
  })
  expect(expansionOf(pvc("20Gi", reported("SomethingNew"))).text).toBe(
    "Expanding to 20Gi: SomethingNew",
  )
  expect(
    expansionOf(pvc("20Gi", reported("NodeResizeInfeasible"))).text,
  ).toMatch(/smaller size that is still larger than 10Gi/)
})

it("the watch line ends on completion, failure, a wait with no Pod using it, or another change", () => {
  const line = (object: unknown, noPods = false) =>
    expansionLine(object, "20Gi", noPods)
  expect(line(pvc("20Gi", { capacity: { storage: "20Gi" } }))).toEqual({
    tone: "done",
    text: "Expanded to 20Gi",
  })
  // The same amount written differently from the requested value.
  expect(
    expansionLine(
      pvc("20480Mi", { capacity: { storage: "20Gi" } }),
      "20Gi",
      false,
    ).tone,
  ).toBe("done")
  expect(line(pvc("20Gi")).tone).toBe("progress")
  const waiting = pvc("20Gi", reported("NodeResizePending"))
  expect(line(waiting).tone).toBe("progress")
  expect(line(waiting, true)).toMatchObject({
    tone: "note",
    text: expect.stringMatching(/No Pod uses it now\.$/),
  })
  expect(
    line(pvc("20Gi", condition("ControllerResizeError", "no space"))),
  ).toMatchObject({ tone: "failed", detail: "no space" })
  expect(line(pvc("30Gi"))).toEqual({
    tone: "note",
    text: "The requested size is now 30Gi, not 20Gi",
  })
})

it("cannot request a value unreadable as a quantity, at or below capacity, or equal to the current request", () => {
  const problem = (typed: string, requested = "10Gi") =>
    sizeProblem(typed, claimOf(pvc(requested)))
  for (const typed of ["", "abc", "20 Gi", "0", "-20Gi"])
    expect(problem(typed)).toBe("Enter a size, such as 20Gi.")
  expect(problem("10Gi")).toMatch(/already has 10Gi/)
  // 10G is smaller than 10Gi.
  expect(problem("10G")).toMatch(/already has 10Gi/)
  expect(problem("20Gi")).toBeNull()
  expect(problem("20G")).toBeNull()
  // An unfinished expansion can be re-requested with a smaller value if it is larger than the
  // current capacity.
  expect(problem("15Gi", "20Gi")).toBeNull()
  expect(problem("20480Mi", "20Gi")).toMatch(/already asks for 20Gi/)
})

it("the change verifies the text of the request read and replaces only the request", () => {
  expect(expandChange("10Gi", "20Gi")).toEqual({
    patch: {
      type: "json",
      body: [
        {
          op: "replace",
          path: "/spec/resources/requests/storage",
          value: "20Gi",
        },
      ],
    },
    expect: [{ pointer: "/spec/resources/requests/storage", value: "10Gi" }],
  })
})

it("stops if the StorageClass does not allow it, and proceeds with a caveat if unreadable", () => {
  const blocker = (storageClass: Check, object: unknown = pvc("10Gi")) =>
    expandBlocker(claimOf(object), storageClass)
  const allowed: Check = {
    state: "found",
    object: { allowVolumeExpansion: true },
  }
  const unread: Check = { state: "unknown", reason: "forbidden" }
  expect(blocker(allowed)).toBeNull()
  expect(blocker({ state: "found", object: {} })).toBe(
    "StorageClass fast does not allow expansion",
  )
  expect(blocker(unread)).toBeNull()
  expect(expandNotes(claimOf(pvc("10Gi")), unread, "")[1]).toBe(
    "Could not check whether StorageClass fast allows expansion.",
  )
  expect(expandNotes(claimOf(pvc("10Gi")), allowed, "")).toHaveLength(1)
  expect(blocker(allowed, pvc("10Gi", { phase: "Pending" }))).toMatch(
    /not bound/,
  )
  expect(
    blocker(allowed, pvc("10Gi", {}, { storageClassName: undefined })),
  ).toMatch(/no StorageClass/)
  expect(
    blocker(allowed, {
      ...pvc("10Gi"),
      metadata: { deletionTimestamp: "2026-12-01T00:00:00Z" },
    }),
  ).toMatch(/being deleted/)
})

it("the mark changes when the state or stage advances, and not by only re-reading capacity", () => {
  const asked = claimStage(pvc("20Gi"))
  expect(claimStage(pvc("20Gi"))).toBe(asked)
  expect(claimStage(pvc("20Gi", reported("NodeResizePending")))).not.toBe(asked)
  expect(claimStage(pvc("20Gi", { phase: "Lost" }))).not.toBe(asked)
})

it("reports about the capacity of a previous request are not taken as the current failure or stage", () => {
  const old = (name: string, allocated: string) => ({
    ...reported(name),
    allocatedResources: { storage: allocated },
    ...condition("ControllerResizeError", "quota exceeded"),
  })
  for (const name of ["ControllerResizeInfeasible", "NodeResizePending"])
    expect(expansionOf(pvc("15Gi", old(name, "100Gi")))).toEqual({
      stage: "requested",
      text: "Asked for 15Gi. No progress has been reported yet.",
      message: "",
    })
  // The same amount written differently is a report of the current request.
  expect(
    expansionOf(pvc("15Gi", old("ControllerResizeInfeasible", "15360Mi"))),
  ).toMatchObject({ stage: "failed", message: "quota exceeded" })
  // The previous request is complete and the current request fits in that capacity.
  expect(
    expansionOf(
      pvc("15Gi", {
        ...old("ControllerResizeInfeasible", "100Gi"),
        capacity: { storage: "100Gi" },
      }),
    ).stage,
  ).toBe("none")
})

it("in the old form without capacity, a failure present before sending is not the current request's", () => {
  const failed = (requested: string, lastTransitionTime: string) =>
    pvc(requested, {
      conditions: [
        {
          type: "ControllerResizeError",
          status: "True",
          message: "no space",
          lastTransitionTime,
        },
      ],
    })
  const before = failed("100Gi", "t1")
  expect(expansionLine(failed("15Gi", "t1"), "15Gi", false, before)).toEqual({
    tone: "progress",
    text: "Asked for 15Gi. No progress has been reported yet.",
  })
  expect(
    expansionLine(failed("15Gi", "t2"), "15Gi", false, before),
  ).toMatchObject({ tone: "failed", detail: "no space" })
})
