import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { ChangeRecord } from "@/adapter/in/components/ChangeRecord"
import type { ChangeEntry } from "@/domain/change-record"

afterEach(cleanup)

const show = (
  { at, several }: Pick<ChangeEntry, "at" | "several">,
  more: { interval?: number | null; lost?: boolean } = {},
) =>
  render(
    <ChangeRecord
      record={{
        recording: {
          startedAt: 0,
          object: {},
          readAt: at,
          entries: [{ at, since: 0, writers: [], fields: [], several }],
          dropped: false,
        },
        interval: 10_000,
        lost: false,
        start: () => {},
        clear: () => {},
        ...more,
      }}
    />,
  )

const GAP = /not read for a while/
const SEVERAL = /changed more than once/

it.each([
  [90_000, false, false, false],
  [90_001, false, true, false],
  [10_000, true, false, true],
])(
  "the note %i ms after the previous read, multiple changes %s",
  (at, several, gap, more) => {
    show({ at, several })
    expect(screen.queryByText(GAP) !== null).toBe(gap)
    expect(screen.queryByText(SEVERAL) !== null).toBe(more)
  },
)

it.each([
  [{}, /^Reads every 10 seconds/],
  [{ interval: null }, /^Updates are paused/],
  [{ interval: null, lost: true }, /^This resource is gone or was replaced/],
])("reading-guide sentence %o", (more, text) => {
  show({ at: 1, several: false }, more)
  expect(screen.getByText(text)).toBeTruthy()
})
