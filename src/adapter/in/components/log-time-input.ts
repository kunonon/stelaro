// Turns the text of the From a time input into a time. Does not use React.

export type TimeInput = { time: string } | { error: string }

const UNITS: Record<string, number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
}

const EXAMPLES =
  "Enter a time such as 15m, 2h, 10:30, 10:30:15, or 2026-12-23 10:30."

// Reads durations (15m, 1h30m), times only (10:30, 10:30:15), datetimes (2026-12-23 10:30) and RFC
// 3339.
// A time only means today, or yesterday if it has not come yet. Without a time zone, it is UTC if
// utc is set, otherwise the local time zone.
export function parseLogTime(
  text: string,
  now: number,
  utc: boolean,
): TimeInput {
  const value = text.trim()
  const settle = (at: number): TimeInput =>
    Number.isNaN(at)
      ? { error: EXAMPLES }
      : at > now
        ? { error: "That time is in the future." }
        : { time: new Date(at).toISOString() }
  if (/^(\d+[smhd])+$/i.test(value)) {
    let elapsed = 0
    for (const [, count, unit] of value.matchAll(/(\d+)([smhd])/gi))
      elapsed += Number(count) * UNITS[unit.toLowerCase()]
    const at = new Date(now - elapsed)
    return Number.isNaN(at.getTime()) || at.getUTCFullYear() < 1970
      ? { error: EXAMPLES }
      : { time: at.toISOString() }
  }
  const zone = utc ? "Z" : ""
  const clock = /^(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(value)
  if (clock) {
    const [hours, minutes, seconds] = [clock[1], clock[2], clock[3] ?? 0].map(
      Number,
    )
    if (hours > 23 || minutes > 59 || seconds > 59) return { error: EXAMPLES }
    // Go back the date first, then set the time. Subtracting 24 hours is off on daylight saving
    // transition days.
    const on = (back: number) => {
      const day = new Date(now)
      if (utc) {
        day.setUTCDate(day.getUTCDate() - back)
        return day.setUTCHours(hours, minutes, seconds, 0)
      }
      day.setDate(day.getDate() - back)
      return day.setHours(hours, minutes, seconds, 0)
    }
    return settle(on(0) > now ? on(1) : on(0))
  }
  const dated =
    /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)\s*(Z|[+-]\d\d:?\d\d)?$/i.exec(
      value,
    )
  if (!dated) return { error: EXAMPLES }
  const [, day, time, offset] = dated
  // Date reads February 30 as March 2, so check that the date exists
  const midnight = new Date(`${day}T00:00:00Z`)
  if (
    Number.isNaN(midnight.getTime()) ||
    !midnight.toISOString().startsWith(day)
  )
    return { error: EXAMPLES }
  const shift = offset?.replace(/^([+-]\d\d)(\d\d)$/, "$1:$2").toUpperCase()
  return settle(
    Date.parse(`${day}T${time.replace(/(\.\d{3})\d+/, "$1")}${shift ?? zone}`),
  )
}
