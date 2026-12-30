import { useMemo, useState } from "react"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import type { KeyedLogLine } from "@/adapter/in/hooks/log-follow"
import { logPatterns } from "@/domain/log-patterns"
import { plural } from "@/domain/plural"

const number = (value: number) => value.toLocaleString("en-US")
const countOf = (lines: number) =>
  `${number(lines)} ${lines === 1 ? "line" : "lines"}`

// Table that groups lines of the same shape. Pressing a shape moves to the log filtered to lines of
// that shape.
export function LogPatterns({
  lines: received,
  matching,
  timeOf,
  onPick,
}: {
  // Lines to count.
  lines: readonly KeyedLogLine[]
  // Whether only lines matching the search are counted. The shape filter receives the lines before
  // it is applied, so that another shape can be chosen.
  matching: boolean
  timeOf: (time: string) => string
  onPick: (pattern: string) => void
}) {
  // While hovered or entered by keyboard, count with the lines at that moment, so that arriving
  // lines do not reorder things and cause a different row to be pressed, or remove the focused
  // button from the table.
  const [held, setHeld] = useState<readonly KeyedLogLine[] | null>(null)
  const hold = () => setHeld((current) => current ?? received)
  const lines = held ?? received
  const { patterns, ranges, total } = useMemo(() => logPatterns(lines), [lines])
  const clock = (time: string | null) => (time === null ? "" : timeOf(time))
  return (
    <section
      aria-label="Patterns"
      className="min-h-0 flex-1 overflow-auto px-3 py-2 text-sm"
    >
      <p className="text-xs text-muted-foreground">
        {`Counted ${countOf(total)} from ${plural(ranges.length, "pod")}${matching ? ", only those that match the search" : ""}. Times, IDs, IP addresses, and numbers of 4 or more digits are treated as the same.`}
      </p>
      {ranges.length > 0 && (
        <ul
          aria-label="Counted range of each pod"
          className="mt-1 mb-2 text-xs text-muted-foreground tabular-nums"
        >
          {ranges.map(({ uid, pod, lines, first, last }) => (
            <li key={uid || pod}>
              {`${pod}: ${countOf(lines)}${first === null ? "" : `, ${clock(first)} to ${clock(last)}`}`}
            </li>
          ))}
        </ul>
      )}
      {patterns.length > 0 && (
        // biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside handle pressing. Here we only watch whether it is hovered or entered
        <div
          onMouseEnter={hold}
          onMouseLeave={(event) => {
            if (!event.currentTarget.querySelector(":focus-visible"))
              setHeld(null)
          }}
          onFocus={(event) => {
            if (event.target.matches(":focus-visible")) hold()
          }}
          onBlur={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget) &&
              !event.currentTarget.matches(":hover")
            )
              setHeld(null)
          }}
        >
          <SectionTable
            label="Log patterns"
            columns={[
              {
                name: "Count",
                cell: ({ count }) => number(count),
                sortValue: ({ count }) => count,
              },
              {
                name: "Pattern",
                wrap: "wide",
                cell: ({ pattern }) => (
                  <button
                    type="button"
                    title="Show only the lines of this pattern"
                    className="rounded-sm text-left font-mono text-xs underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onPick(pattern)}
                  >
                    {pattern || "(empty line)"}
                  </button>
                ),
              },
              {
                name: "Pods",
                cell: ({ pods }) => number(pods),
                sortValue: ({ pods }) => pods,
              },
              {
                name: "First",
                cell: ({ first }) => clock(first),
                sortValue: ({ first }) => first,
              },
              {
                name: "Last",
                cell: ({ last }) => clock(last),
                sortValue: ({ last }) => last,
              },
            ]}
            rows={patterns}
            rowKey={({ pattern }) => pattern}
          />
        </div>
      )}
    </section>
  )
}
