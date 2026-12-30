import { localTime } from "@/adapter/in/components/date-time"
import type { LogBars } from "@/adapter/in/components/log-bars"
import { BarStrip } from "@/adapter/in/ui/bar-strip"
import { plural } from "@/domain/plural"
import type { LogTime } from "@/domain/settings"

// Bars of line counts over time, with the times at both ends.
export function LogBarRow({
  width,
  bars,
  time,
  perPod,
  matching,
  dropped,
  onPick,
}: LogBars & {
  // Time zone of the times. off means the local time zone.
  time: LogTime
  // When showing them together, also add the per-Pod counts to the name.
  perPod: boolean
  // Whether only matching lines are counted.
  matching: boolean
  // Whether old lines were discarded due to the limit.
  dropped: boolean
  // key of the first line of the pressed bar, and its start time.
  onPick: (key: number, from: string) => void
}) {
  const dateTime = (at: number) => {
    const iso = new Date(at).toISOString()
    return time === "utc"
      ? `${iso.slice(0, 10)} ${iso.slice(11, 19)}`
      : localTime(iso)
  }
  const first = bars[0].start
  const end = bars[bars.length - 1].start + width
  // When it spans 2 days or more, add the date too.
  const withDate = dateTime(first).slice(0, 10) !== dateTime(end).slice(0, 10)
  const label = (at: number) =>
    withDate ? dateTime(at) : dateTime(at).slice(11)
  return (
    <div className="flex items-center gap-2 border-b px-3 text-xs text-muted-foreground tabular-nums">
      {dropped && <span className="shrink-0">Older lines were dropped</span>}
      <span className="shrink-0">{label(first)}</span>
      <BarStrip
        label={matching ? "Matching lines over time" : "Lines over time"}
        bars={bars.map((bar) => ({
          value: bar.count,
          marked: bar.missed,
          label: [
            `${label(bar.start)} to ${label(bar.start + width)}`,
            plural(bar.count, "line"),
            ...(perPod
              ? bar.pods.map(
                  ([pod, count]) => `${pod}: ${count.toLocaleString("en-US")}`,
                )
              : []),
            ...(bar.missed ? ["some lines may be missing"] : []),
          ].join(", "),
        }))}
        onPick={(index) => {
          const bar = bars[index]
          if (bar.key !== null) onPick(bar.key, label(bar.start))
        }}
      />
      <span className="shrink-0">{label(end)}</span>
    </div>
  )
}
