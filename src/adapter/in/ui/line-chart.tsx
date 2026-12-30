import { useId, useState } from "react"
import {
  type ChartPoint,
  linePath,
  nearest,
} from "@/adapter/in/ui/line-chart-path"

export interface ChartLine {
  name: string
  points: readonly ChartPoint[]
  // The main line, or the comparison (dotted and dashed lines).
  look: keyof typeof LOOKS
}

const LOOKS = {
  main: { className: "stroke-success", dash: undefined, width: 2 },
  dotted: { className: "stroke-foreground", dash: "2 3", width: 1.5 },
  dashed: { className: "stroke-foreground", dash: "7 4", width: 1.5 },
}

export interface ChartMark {
  at: number
  name: string
  // An attention-drawing line, or a subdued dotted line.
  alert: boolean
}

// A line chart over time. Drawn with SVG without a drawing library.
// An invisible range input for choosing the time is overlaid, so values can be read with pointer or
// keyboard.
export function LineChart({
  label,
  lines,
  marks = [],
  from,
  to,
  step,
  top,
  format,
  formatTime,
}: {
  // What the chart is.
  label: string
  // The last value of the first line is shown initially.
  lines: readonly ChartLine[]
  // The times at which to draw vertical lines. Those with the same name are combined into one in
  // the legend.
  marks?: readonly ChartMark[]
  // The times at the left and right ends and the point interval (all in milliseconds).
  from: number
  to: number
  step: number
  // The top value of the vertical axis.
  top: number
  format: (value: number) => string
  formatTime: (at: number) => string
}) {
  const noteId = useId()
  // The time whose value is being read. null if none selected.
  const [cursor, setCursor] = useState<number | null>(null)
  const gap = step * 1.5
  const x = (at: number) => ((at - from) / (to - from)) * 100
  const y = (value: number) => 100 - (Math.min(value, top) / top) * 100
  const at = cursor ?? lines[0]?.points[lines[0].points.length - 1]?.at ?? to
  const values = lines.map(({ name, points, look }) => {
    const point = nearest(points, at, gap)
    return { name, look, text: point ? format(point.value) : "No data" }
  })
  const legend = marks.filter(
    ({ name }, index) =>
      marks.findIndex((mark) => mark.name === name) === index,
  )
  const reading = [
    formatTime(at),
    ...values.map(({ name, text }) => `${name} ${text}`),
    ...marks
      .filter((mark) => Math.abs(mark.at - at) <= step)
      .map(({ name }) => name),
  ].join(", ")
  return (
    <figure className="min-w-0">
      <figcaption className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-xs">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground tabular-nums">
          {formatTime(at)}
        </span>
        {values.map(({ name, look, text }) => (
          <span key={name} className="inline-flex items-center gap-1.5">
            <svg aria-hidden="true" className="h-2 w-5">
              <line
                x2="20"
                y1="4"
                y2="4"
                strokeWidth={LOOKS[look].width}
                strokeDasharray={LOOKS[look].dash}
                className={LOOKS[look].className}
              />
            </svg>
            {name}
            <span className="tabular-nums">{text}</span>
          </span>
        ))}
        {legend.map(({ name, alert }) => (
          <span key={name} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`h-3 border-l-2 ${alert ? "border-destructive" : "border-dotted border-muted-foreground"}`}
            />
            {name}
          </span>
        ))}
      </figcaption>
      <div className="mt-1 grid grid-cols-[3.5rem_1fr] gap-x-2 text-xs text-muted-foreground tabular-nums">
        <div
          aria-hidden="true"
          className="flex h-28 flex-col justify-between text-right leading-none"
        >
          <span>{format(top)}</span>
          <span>{format(top / 2)}</span>
          <span>{format(0)}</span>
        </div>
        <div className="relative h-28 rounded-xs has-focus-visible:ring-2 has-focus-visible:ring-ring">
          <svg
            aria-hidden="true"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 size-full overflow-visible fill-none [&_*]:[vector-effect:non-scaling-stroke]"
          >
            <path d="M0 0H100M0 50H100M0 100H100" className="stroke-border" />
            {marks.map((mark) => (
              <path
                key={`${mark.name}-${mark.at}`}
                data-slot="chart-mark"
                d={`M${x(mark.at).toFixed(2)} 0V100`}
                strokeWidth={1.5}
                strokeDasharray={mark.alert ? undefined : "1 3"}
                className={
                  mark.alert ? "stroke-destructive" : "stroke-muted-foreground"
                }
              />
            ))}
            {lines
              .map(({ name, points, look }) => (
                <path
                  key={name}
                  data-slot="chart-line"
                  d={linePath(points, gap, x, y)}
                  strokeWidth={LOOKS[look].width}
                  strokeDasharray={LOOKS[look].dash}
                  strokeLinejoin="round"
                  className={LOOKS[look].className}
                />
              ))
              // Draw the first line on top.
              .reverse()}
            {cursor !== null && (
              <path
                d={`M${x(cursor).toFixed(2)} 0V100`}
                className="stroke-muted-foreground"
              />
            )}
          </svg>
          <input
            type="range"
            aria-label={`${label} at a time`}
            aria-valuetext={reading}
            aria-describedby={noteId}
            min={from}
            max={to}
            step={step}
            value={at}
            className="absolute inset-0 size-full cursor-crosshair opacity-0"
            onChange={(event) => setCursor(Number(event.currentTarget.value))}
            onBlur={() => setCursor(null)}
            onPointerMove={(event) => {
              const box = event.currentTarget.getBoundingClientRect()
              const share = (event.clientX - box.left) / box.width
              const steps =
                (Math.min(Math.max(share, 0), 1) * (to - from)) / step
              setCursor(from + Math.round(steps) * step)
            }}
            onPointerLeave={() => setCursor(null)}
          />
        </div>
        <span />
        <div aria-hidden="true" className="flex justify-between pt-1">
          <span>{formatTime(from)}</span>
          <span>{formatTime(to)}</span>
        </div>
      </div>
      <p id={noteId} className="sr-only">
        {`From ${formatTime(from)} to ${formatTime(to)}.`}
        {marks.length > 0 &&
          ` ${marks.map((mark) => `${mark.name} at ${formatTime(mark.at)}`).join(", ")}.`}
      </p>
    </figure>
  )
}
