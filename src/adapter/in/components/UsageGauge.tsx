import type * as React from "react"
import {
  CALLOUT_STUB,
  calloutShape,
  type LabelSide,
} from "@/adapter/in/components/usage-chart"
import { Meter } from "@/adapter/in/ui/meter"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import type { GaugeLevel, UsageCell } from "@/domain/usage"

// A CPU or memory cell. The usage is written to the right of the bar, and hovering shows a chart
// with a large bar and leader lines for usage, requests and limits.
// Shows "—" when there is no usage.
export function UsageGauge({
  label,
  cell,
}: {
  label: string
  cell: UsageCell | null
}) {
  if (!cell) return <span className="text-muted-foreground">—</span>
  return (
    <Tooltip
      content={<UsageChart label={label} cell={cell} />}
      className="max-w-none rounded-lg border bg-popover px-3.5 py-3 text-popover-foreground shadow-lg"
    >
      <span className="inline-flex items-center gap-2">
        <Meter
          {...(cell.gauge ?? { fill: null })}
          aria-label={label}
          aria-valuetext={cell.detail}
        />
        {cell.gauge ? (
          <>
            <span className="tabular-nums">{cell.text}</span>
            {/* Do not convey meaning by color alone. The container that determined the color is
                also written as text.
                The text color is left to the row so that it stays readable on a filled row. */}
            {cell.closest && (
              <span aria-hidden="true" className="text-xs tabular-nums">
                {cell.closest}
              </span>
            )}
          </>
        ) : (
          // Without a bar there is no Meter to announce, so whether requests and limits exist is
          // conveyed in text
          <>
            <span className="tabular-nums" aria-hidden="true">
              {cell.text}
            </span>
            <span className="sr-only">{cell.detail}</span>
          </>
        )}
      </span>
    </Tooltip>
  )
}

const FILL: Record<GaugeLevel, string> = {
  normal: "bg-success",
  warning: "bg-warning",
  critical: "bg-destructive",
}
const TEXT: Record<GaugeLevel, string> = {
  normal: "text-success",
  warning: "text-warning",
  critical: "text-destructive",
}
const SIDE: Record<LabelSide, string> = {
  start: "",
  middle: "-translate-x-1/2",
  end: "-translate-x-full",
}

// Labels laid out below the bar. They are split into levels so that close values do not overlap.
interface BelowLabel {
  at: number
  text: string
  // The leader line for requests is drawn from the vertical line through the bar, and its text is
  // darker
  request: boolean
}

// Draws a 1px-wide vertical line at position at (0 to 1) of the bar, within the bar's width
const lineLeft = (at: number) => `calc(${at * 100}% - ${at}px)`

// Top and height of the bar, top of the first level below the bar, and spacing between levels (px)
const BAR_TOP = 24
const BAR_HEIGHT = 10
const BELOW_TOP = 50
const ROW = 18

// The tip content. Screen reader output is handled by the bar in the list (aria-valuetext and
// sr-only text), and Tooltip content does not reach assistive technology, so the chart is hidden.
function UsageChart({ label, cell }: { label: string; cell: UsageCell }) {
  const gauge = cell.gauge
  const below: BelowLabel[] = []
  if (gauge) {
    if (cell.request !== null && cell.request === cell.limit) {
      below.push({
        at: 1,
        text: `Requests & Limits ${cell.limit}`,
        request: true,
      })
    } else {
      if (cell.request !== null && gauge.mark !== null)
        below.push({
          at: gauge.mark,
          text: `Requests ${cell.request}`,
          request: true,
        })
      below.push({
        at: 1,
        text: cell.limit === null ? "No limits" : `Limits ${cell.limit}`,
        request: false,
      })
    }
  }
  const merged = below.length === 1 && below[0].request
  return (
    <div aria-hidden="true" className="text-xs">
      <div className="font-medium text-muted-foreground">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-2">
        <span className="font-semibold text-xl tabular-nums tracking-tight">
          {cell.text}
        </span>
        <span className="text-muted-foreground tabular-nums">
          {cell.share ?? "Usage"}
        </span>
      </div>
      {gauge ? (
        <div
          data-slot="usage-chart"
          className="relative mt-2 w-64"
          style={{ height: BELOW_TOP + ROW * (below.length - 1) + 16 }}
        >
          <Callout
            at={gauge.fill}
            top={0}
            from={BAR_TOP}
            className={`font-semibold ${TEXT[gauge.level]}`}
            lineClassName={FILL[gauge.level]}
          >
            Usage {cell.text}
          </Callout>
          <span
            className={`absolute inset-x-0 overflow-hidden rounded-full bg-foreground/15 ${
              gauge.open ? "mask-r-from-60%" : ""
            }`}
            style={{ top: BAR_TOP, height: BAR_HEIGHT }}
          >
            <span
              data-slot="usage-chart-fill"
              className={`block h-full rounded-full ${FILL[gauge.level]}`}
              style={{ width: `${gauge.fill * 100}%` }}
            />
          </span>
          {gauge.mark !== null && !merged && (
            <span
              data-slot="usage-chart-request"
              className="absolute w-px bg-foreground"
              style={{
                left: lineLeft(gauge.mark),
                top: BAR_TOP - 4,
                height: BAR_HEIGHT + 8,
              }}
            />
          )}
          {gauge.over && (
            <span
              className="absolute left-full pl-0.5 leading-none"
              style={{ top: BAR_TOP }}
            >
              ›
            </span>
          )}
          {below.map((item, row) => (
            <Callout
              key={item.text}
              at={item.at}
              top={BELOW_TOP + ROW * row}
              from={BAR_TOP + BAR_HEIGHT + (item.request && !merged ? 4 : 0)}
              className={
                item.request
                  ? "font-medium text-foreground"
                  : "text-muted-foreground"
              }
              lineClassName="bg-muted-foreground"
            >
              {item.text}
            </Callout>
          ))}
        </div>
      ) : cell.known ? (
        // There is nothing to compare against. Use the same shape as the empty dashed frame in the
        // list, and leave the usage to the heading.
        <div className="mt-3 flex h-7 w-64 items-center justify-center rounded-sm border border-muted-foreground border-dashed font-medium text-muted-foreground">
          No requests / No limits
        </div>
      ) : null}
    </div>
  )
}

// Draws a line from from (px) at position at (0 to 1) of the bar and places a label at top (px).
// The line to a label pushed to the edge is L-shaped.
function Callout({
  at,
  top,
  from,
  className,
  lineClassName,
  children,
}: {
  at: number
  top: number
  from: number
  className: string
  lineClassName: string
  children: React.ReactNode
}) {
  const shape = calloutShape(at, from, top)
  return (
    <>
      <span
        className={`absolute w-px ${lineClassName}`}
        style={{
          left: lineLeft(at),
          top: shape.lineTop,
          height: shape.lineHeight,
        }}
      />
      {shape.stub && (
        <span
          data-slot="usage-chart-stub"
          className={`absolute h-px ${lineClassName}`}
          style={{
            left:
              shape.stub.toward === 1
                ? lineLeft(at)
                : `calc(${lineLeft(at)} - ${CALLOUT_STUB}px)`,
            top: shape.stub.top,
            width: CALLOUT_STUB + 1,
          }}
        />
      )}
      <span
        className={`absolute whitespace-nowrap leading-4 tabular-nums ${SIDE[shape.side]} ${className}`}
        style={{ left: `calc(${at * 100}% + ${shape.shift}px)`, top }}
      >
        {children}
      </span>
    </>
  )
}
