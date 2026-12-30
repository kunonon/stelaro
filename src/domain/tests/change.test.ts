import { expect, it } from "vitest"
import {
  type ChangeOutcome,
  notSentLine,
  outcomeLine,
  scaleChange,
} from "@/domain/change"

it("changing replicas checks the current count, and at 0 checks that the field is absent", () => {
  expect(scaleChange(2, 0)).toEqual({
    subresource: "scale",
    patch: {
      type: "json",
      body: [{ op: "add", path: "/spec/replicas", value: 0 }],
    },
    expect: [{ pointer: "/spec/replicas", value: 2 }],
  })
  // A scale of 0 replicas returns with spec as {}, so verifying /spec/replicas is always rejected.
  expect(scaleChange(0, 3).expect).toEqual([{ pointer: "/spec", value: {} }])
})

const rejected = (
  extra: Partial<Extract<ChangeOutcome, { kind: "rejected" }>> = {},
): ChangeOutcome => ({
  kind: "rejected",
  code: 422,
  error: "the server rejected our request",
  conflict: false,
  replaced: false,
  changed: false,
  causes: [],
  ...extra,
})

it("attaches warnings to the line of a completed change", () => {
  const done = { kind: "done", object: null } as const
  expect(outcomeLine({ ...done, warnings: [] }, "Scaled to 3")).toEqual({
    tone: "done",
    text: "Scaled to 3",
  })
  expect(outcomeLine({ ...done, warnings: ["a", "b"] }, "Scaled")).toEqual({
    tone: "done",
    text: "Scaled",
    detail: "a\nb",
  })
})

it("the line of a change that did not complete distinguishes what differed from not knowing whether it completed", () => {
  const text = (outcome: ChangeOutcome) => {
    const line = outcomeLine(outcome, "Done")
    expect(line.tone).toBe("failed")
    return line.text
  }
  expect(text(rejected())).toBe("The cluster rejected the change")
  expect(outcomeLine(rejected(), "Done").detail).toBe(
    "The server rejected our request",
  )
  // Such as etcd timeouts. The write may have completed. A 429 rejected for congestion changed
  // nothing.
  expect(text(rejected({ code: 500 }))).toBe(
    "Could not confirm the result of the change",
  )
  expect(text(rejected({ code: 429 }))).toBe("The cluster rejected the change")
  expect(text(rejected({ replaced: true, conflict: true }))).toContain(
    "deleted and created again",
  )
  for (const extra of [{ changed: true }, { conflict: true }]) {
    expect(text(rejected(extra))).toContain("changed after it was read")
  }
  expect(text({ kind: "unanswered", error: "no response" })).toBe(
    "Could not confirm the result of the change",
  )
  expect(notSentLine("read-only mode is on")).toEqual({
    tone: "failed",
    text: "The change was not sent",
    detail: "Read-only mode is on",
  })
})
