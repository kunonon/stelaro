// Reading cron expressions and computing schedule times. Behaves the same as the CronJob controller
// (robfig/cron v3 standard rules).
// Expressions are read and times computed only here.

export type Cron =
  | {
      kind: "fields"
      minutes: ReadonlySet<number>
      hours: ReadonlySet<number>
      days: ReadonlySet<number>
      months: ReadonlySet<number>
      weekdays: ReadonlySet<number>
      // If day or weekday is * or ?, runs on days matching both. If both are values, runs if either
      // matches.
      eitherDay: boolean
      // Whether hour, day, month and weekday are all full (an expression determined by minutes
      // alone).
      everyHour: boolean
      // TZ= or CRON_TZ= at the start of the expression. null if none.
      zone: string | null
    }
  // @every. An interval from the previous run, so times are not computed.
  | { kind: "every" }
  | { kind: "invalid"; reason: string }

const MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
}

interface Bounds {
  label: string
  min: number
  max: number
  // Names that can be written in place of values. The first is the value of min.
  names?: readonly string[]
}

const FIELDS: readonly Bounds[] = [
  { label: "minute", min: 0, max: 59 },
  { label: "hour", min: 0, max: 23 },
  { label: "day of month", min: 1, max: 31 },
  {
    label: "month",
    min: 1,
    max: 12,
    names: "jan feb mar apr may jun jul aug sep oct nov dec".split(" "),
  },
  {
    label: "day of week",
    min: 0,
    max: 6,
    names: "sun mon tue wed thu fri sat".split(" "),
  },
]

interface Field {
  values: Set<number>
  // Whether the field is written as * or ?. With a step greater than 1, such as */2, it is treated
  // as a field listing values.
  star: boolean
}

// Returns a reason string if unreadable.
function parseField(source: string, bounds: Bounds): Field | string {
  const { label, min, max, names } = bounds
  const problem = `${label} "${source}" is not valid`
  const number = (part: string) => {
    const named = names?.indexOf(part.toLowerCase()) ?? -1
    if (named >= 0) return min + named
    return /^\+?\d+$/.test(part) ? Number(part) : Number.NaN
  }
  const values = new Set<number>()
  let star = false
  // Empty elements (such as a trailing ,) are skipped.
  for (const item of source.split(",").filter((item) => item !== "")) {
    const [range, step, ...moreSteps] = item.split("/")
    const [low, high, ...moreEnds] = range.split("-")
    if (moreSteps.length > 0 || moreEnds.length > 0) return problem
    const any = low === "*" || low === "?"
    const by = step === undefined ? 1 : /^\+?\d+$/.test(step) ? Number(step) : 0
    const start = any ? min : number(low)
    const end = any
      ? max
      : high !== undefined
        ? number(high)
        : step !== undefined
          ? max
          : start
    if (!(by > 0 && start >= min && end <= max && start <= end)) return problem
    if (any && by === 1) star = true
    for (let value = start; value <= end; value += by) values.add(value)
  }
  return { values, star }
}

export function parseCron(schedule: string): Cron {
  let source = schedule
  let zone: string | null = null
  const prefixed = /^(?:CRON_)?TZ=(\S*)\s+(.*)$/s.exec(schedule)
  if (prefixed) {
    zone = prefixed[1] || "UTC"
    source = prefixed[2].trim()
  }
  if (/^@every\s/.test(source)) return { kind: "every" }
  if (source.startsWith("@")) {
    const macro = new Map(Object.entries(MACROS)).get(source)
    if (!macro) return { kind: "invalid", reason: `"${source}" is not known` }
    source = macro
  }
  const parts = source.split(/\s+/).filter((part) => part !== "")
  if (parts.length !== FIELDS.length)
    return {
      kind: "invalid",
      reason: `expected ${FIELDS.length} fields, found ${parts.length}`,
    }
  const fields: Field[] = []
  for (const [at, bounds] of FIELDS.entries()) {
    const field = parseField(parts[at], bounds)
    if (typeof field === "string") return { kind: "invalid", reason: field }
    fields.push(field)
  }
  const [minutes, hours, days, months, weekdays] = fields
  return {
    kind: "fields",
    minutes: minutes.values,
    hours: hours.values,
    days: days.values,
    months: months.values,
    weekdays: weekdays.values,
    eitherDay: !days.star && !weekdays.star,
    everyHour:
      hours.values.size === 24 &&
      months.values.size === 12 &&
      days.values.size === 31 &&
      weekdays.values.size === 7,
    zone,
  }
}

type CronFields = Extract<Cron, { kind: "fields" }>

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

// Creation is slow, so one per time zone is reused. null for unknown time zones.
const formats = new Map<string, Intl.DateTimeFormat | null>()
function formatOf(zone: string): Intl.DateTimeFormat | null {
  let format = formats.get(zone)
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
      })
    } catch {
      format = null
    }
    formats.set(zone, format)
  }
  return format
}

// Whether the name is in this computer's time zone data.
export const isKnownZone = (zone: string): boolean => formatOf(zone) !== null

// The time zone offset (milliseconds) at that time.
function offsetAt(zone: string, at: number): number {
  const parts: Record<string, number> = {}
  for (const { type, value } of formatOf(zone)?.formatToParts(at) ?? [])
    parts[type] = Number(value)
  return (
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    ) -
    Math.floor(at / 1000) * 1000
  )
}

// The offset from UTC (in the -04:00 form).
export const zoneOffset = (zone: string, at: number): string => {
  const minutes = Math.round(offsetAt(zone, at) / MINUTE)
  const part = (value: number) => String(Math.floor(value)).padStart(2, "0")
  const size = Math.abs(minutes)
  return `${minutes < 0 ? "-" : "+"}${part(size / 60)}:${part(size % 60)}`
}

// 2026-12-24 09:00 on the time zone's clock.
export const zonedTime = (zone: string, at: number): string =>
  new Date(at + offsetAt(zone, at)).toISOString().slice(0, 16).replace("T", " ")

function isRunDay(cron: CronFields, day: number): boolean {
  const date = new Date(day)
  if (!cron.months.has(date.getUTCMonth() + 1)) return false
  const inMonth = cron.days.has(date.getUTCDate())
  const inWeek = cron.weekdays.has(date.getUTCDay())
  return cron.eitherDay ? inMonth || inWeek : inMonth && inWeek
}

// Schedules of one calendar day in the time zone (day is the value of that day's midnight treated
// as UTC), earliest first.
// On days when the offset changes, does not run at skipped times and runs twice at times occurring
// twice.
function runsOn(cron: CronFields, zone: string, day: number): number[] {
  // Offsets range from -12 to +14 hours, so that day always falls within this span.
  let from = day - DAY
  let to = day + 2 * DAY
  const before = offsetAt(zone, from)
  const after = offsetAt(zone, to)
  const walls = [...cron.hours].flatMap((hour) =>
    [...cron.minutes].map((minute) => day + (hour * 60 + minute) * MINUTE),
  )
  const ascending = (a: number, b: number) => a - b
  if (before === after)
    return walls.map((wall) => wall - before).sort(ascending)
  // Finds the time the offset changes (to the minute).
  while (to - from > MINUTE) {
    const middle = from + Math.floor((to - from) / 2 / MINUTE) * MINUTE
    if (offsetAt(zone, middle) === before) from = middle
    else to = middle
  }
  return walls
    .flatMap((wall) => [
      ...(wall - before < to ? [wall - before] : []),
      ...(wall - after >= to ? [wall - after] : []),
    ])
    .sort(ascending)
}

const dayOf = (zone: string, at: number) =>
  Math.floor((at + offsetAt(zone, at)) / DAY) * DAY

const YEARS = 5
const yearOf = (day: number) => new Date(day).getUTCFullYear()

// The first schedule after at. null if none within 5 years (February 31 and so on; the controller
// also stops searching there).
export function nextRun(
  cron: CronFields,
  zone: string,
  at: number,
): number | null {
  const start = dayOf(zone, at)
  for (let day = start; yearOf(day) <= yearOf(start) + YEARS; day += DAY) {
    if (!isRunDay(cron, day)) continue
    const run = runsOn(cron, zone, day).find((run) => run > at)
    if (run !== undefined) return run
  }
  return null
}

// The last schedule after after and up to until. null if none.
export function previousRun(
  cron: CronFields,
  zone: string,
  { after, until }: { after: number; until: number },
): number | null {
  const first = dayOf(zone, after)
  const start = dayOf(zone, until)
  for (
    let day = start;
    day >= first && yearOf(day) >= yearOf(start) - YEARS;
    day -= DAY
  ) {
    if (!isRunDay(cron, day)) continue
    const run = runsOn(cron, zone, day)
      .reverse()
      .find((run) => run <= until)
    if (run !== undefined) return run > after ? run : null
  }
  return null
}

// Up to count schedules after at.
export function nextRuns(
  cron: CronFields,
  zone: string,
  at: number,
  count: number,
): number[] {
  const runs: number[] = []
  for (let last = at; runs.length < count; ) {
    const run = nextRun(cron, zone, last)
    if (run === null) break
    runs.push(run)
    last = run
  }
  return runs
}
