// Units in steps of 1024. Writing KB or MB, which step by 1000, would not match the values.
const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"]

// Turns a byte count into a readable unit. When rounding to 1 decimal place gives 1024, it carries
// up to the next unit instead of showing 1024.0 KiB.
export function formatBytes(bytes: number | null): string {
  if (bytes === null) return ""
  const unit = unitOf(bytes)
  return `${inUnit(bytes, unit)} ${UNITS[unit]}`
}

const unitOf = (bytes: number): number => {
  let value = bytes
  let unit = 0
  while (unit < UNITS.length - 1 && Math.round(value * 10) / 10 >= 1024) {
    value /= 1024
    unit += 1
  }
  return unit
}

const inUnit = (bytes: number, unit: number): string =>
  unit === 0 ? `${bytes}` : (bytes / 1024 ** unit).toFixed(1)

// Transfer progress. When the total is known, both are written in the unit of the total (13.0 of
// 200.0 MiB).
export function formatByteProgress(
  bytes: number,
  total: number | null,
): string {
  if (total === null) return formatBytes(bytes)
  const unit = unitOf(total)
  return `${inUnit(bytes, unit)} of ${inUnit(total, unit)} ${UNITS[unit]}`
}

const DAY_HOURS = 24
const YEAR_DAYS = 365

// Turns an elapsed time or running duration (milliseconds) into text with the same breakpoints as
// kubectl AGE (apimachinery's HumanDuration): 45s, 5m30s, 90m, 4h15m, 26h, 3d8h, 400d, 2y5d. The
// lower unit is omitted when the remainder is 0. A negative value under 2 seconds is taken as a
// slight clock skew and shown as 0s; a larger one is empty. Non-numbers are empty too.
export function formatElapsed(ms: number): string {
  const seconds = Math.trunc(ms / 1000)
  if (Number.isNaN(seconds) || seconds < -1) return ""
  if (seconds < 120) return `${Math.max(seconds, 0)}s`
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / DAY_HOURS)
  // The lower unit is added only when there is a remainder.
  const pair = (whole: string, rest: number, unit: string) =>
    rest === 0 ? whole : `${whole}${rest}${unit}`
  if (minutes < 10) return pair(`${minutes}m`, seconds % 60, "s")
  if (hours < 3) return `${minutes}m`
  if (hours < 8) return pair(`${hours}h`, minutes % 60, "m")
  if (hours < 48) return `${hours}h`
  if (days < 8) return pair(`${days}d`, hours % DAY_HOURS, "h")
  if (days < 2 * YEAR_DAYS) return `${days}d`
  const years = Math.floor(days / YEAR_DAYS)
  return years < 8 ? pair(`${years}y`, days % YEAR_DAYS, "d") : `${years}y`
}

// Appends ago to an elapsed time (milliseconds). Empty when no elapsed time can be produced, for
// example due to clock skew.
export function elapsedAgo(ms: number): string {
  const elapsed = formatElapsed(ms)
  return elapsed && `${elapsed} ago`
}
