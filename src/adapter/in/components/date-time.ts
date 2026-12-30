// Date and time formats for the UI. The local time zone depends on the environment, so this lives
// on the UI side, not in domain.

const pad = (value: number) => String(value).padStart(2, "0")

// Converts an API time (RFC 3339, UTC) to the form 2026-12-06 19:00:00 in the local time zone.
// Returned as is if unreadable.
export function localTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

// Formats a time as 14:03. If it is not today, adds the date, as 2026-12-06 14:03.
export function dayTime(at: number, now: number): string {
  return new Date(at).toDateString() === new Date(now).toDateString()
    ? clockTime(at)
    : localTime(new Date(at).toISOString()).slice(0, -3)
}

// dayTime with seconds: 14:03:12, or 2026-12-06 14:03:12 if not today
export function daySeconds(at: number, now: number): string {
  const time = localTime(new Date(at).toISOString())
  return new Date(at).toDateString() === new Date(now).toDateString()
    ? time.slice(-8)
    : time
}

// Formats a read time (milliseconds) as 14:03 in the local time zone
export function clockTime(at: number): string {
  const date = new Date(at)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// Formats a log time as 2026-12-22 19:00:00.123 +09:00 in the local time zone. Returned as is if
// unreadable.
// Date only holds milliseconds, so digits below that are dropped.
export function localTimeWithOffset(value: string): string {
  const date = new Date(value.replace(/(\.\d{3})\d+/, "$1"))
  if (Number.isNaN(date.getTime())) return value
  const offset = -date.getTimezoneOffset()
  const minutes = Math.abs(offset)
  return `${localTime(date.toISOString())}.${String(date.getMilliseconds()).padStart(3, "0")} ${offset < 0 ? "-" : "+"}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
}
