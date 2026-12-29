import { expect, it } from "vitest"
import {
  RECORD_LIMIT,
  recordRead,
  startRecording,
} from "@/domain/change-record"

const object = (version: number, data: Record<string, string>, status = 0) => ({
  metadata: {
    name: "a",
    resourceVersion: String(version),
    generation: version,
  },
  data,
  status: { status },
})

it("adds one only when the content changes, and advances the comparison base even for status-only changes", () => {
  let recording = startRecording(object(1, { a: "1" }), 100)
  recording = recordRead(recording, object(1, { a: "1" }, 5), 200)
  expect(recording.entries).toEqual([])
  recording = recordRead(recording, object(2, { a: "2", b: "x\ny" }), 300)
  expect(recording.entries).toMatchObject([
    {
      at: 300,
      since: 200,
      several: false,
      fields: [
        { label: "data.a", before: "1", after: "2", diff: "" },
        { label: "data.b", before: null },
      ],
    },
  ])
  // Multi-line values are kept as a diff.
  expect(recording.entries[0].fields[1].diff).toContain("+x\n+y")
  // That it changed two or more times in between is known from the change count. Ordered newest
  // first.
  recording = recordRead(recording, object(4, { a: "2" }), 400)
  expect(recording.entries.map(({ at, several }) => [at, several])).toEqual([
    [400, true],
    [300, false],
  ])
  expect(recording.entries[0].fields[0]).toMatchObject({ after: null })
})

it("drops the oldest records beyond the limit, and keeps the fact that it dropped", () => {
  let recording = startRecording(object(0, { a: "0" }), 0)
  for (let at = 1; at <= RECORD_LIMIT; at++)
    recording = recordRead(recording, object(at, { a: String(at) }), at)
  expect(recording.dropped).toBe(false)
  recording = recordRead(recording, object(999, { a: "x" }), 999)
  expect(recording.entries).toHaveLength(RECORD_LIMIT)
  expect(recording.entries[0].at).toBe(999)
  expect(recording.dropped).toBe(true)
})
