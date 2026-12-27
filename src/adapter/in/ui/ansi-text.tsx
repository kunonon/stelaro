import { cn } from "cn"
import type * as React from "react"
import { memo } from "react"
import { parseAnsi } from "@/domain/ansi"

// Color classes that use --ansi-0 to 15 of index.css. Class names are written out rather than
// built, so that Tailwind can find them.
const COLORS = [
  "text-ansi-0",
  "text-ansi-1",
  "text-ansi-2",
  "text-ansi-3",
  "text-ansi-4",
  "text-ansi-5",
  "text-ansi-6",
  "text-ansi-7",
  "text-ansi-8",
  "text-ansi-9",
  "text-ansi-10",
  "text-ansi-11",
  "text-ansi-12",
  "text-ansi-13",
  "text-ansi-14",
  "text-ansi-15",
]

// Splits the body (one segment starting at offset) by the ranges to highlight. Ranges are positions
// in the whole body, ordered and non-overlapping.
function highlight(
  text: string,
  offset: number,
  ranges: readonly (readonly [start: number, end: number])[],
): React.ReactNode {
  const parts: React.ReactNode[] = []
  let at = 0
  for (const [from, to] of ranges) {
    const start = Math.max(from - offset, at)
    const end = Math.min(to - offset, text.length)
    if (start >= end) continue
    if (start > at) parts.push(text.slice(at, start))
    parts.push(
      <mark key={start} className="bg-match text-match-foreground">
        {text.slice(start, end)}
      </mark>,
    )
    at = end
  }
  if (parts.length === 0) return text
  if (at < text.length) parts.push(text.slice(at))
  return parts
}

// Renders one line, which may contain terminal control sequences, with colors and bold. Only the
// text without colors goes into the DOM, so.
// search and copying selected text give the body without color specifications.
// ranges are the ranges to highlight (positions in the body without colors). A range that spans
// color segments is split into a mark per segment.
// A line with neither ESC nor ranges is returned as a string without creating segments (logs have
// thousands of lines, and most have no color).
// Lines with the same text and ranges are not re-rendered.
const AnsiText = memo(function AnsiText({
  text,
  ranges = [],
}: {
  text: string
  ranges?: readonly (readonly [start: number, end: number])[]
}) {
  if (!text.includes("\x1b")) return highlight(text, 0, ranges)
  let offset = 0
  return parseAnsi(text).map((segment, at) => {
    const start = offset
    offset += segment.text.length
    return (
      <span
        // biome-ignore lint/suspicious/noArrayIndexKey: segments are determined by text alone, and the same text gives the same sequence
        key={at}
        className={
          cn(
            segment.color !== null && COLORS[segment.color],
            segment.bold && "font-semibold",
          ) || undefined
        }
      >
        {highlight(segment.text, start, ranges)}
      </span>
    )
  })
})

export { AnsiText }
