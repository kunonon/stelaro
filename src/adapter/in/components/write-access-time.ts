// Texts of the write expiry time and remaining duration. They depend on the local time zone, so
// they are not in domain.
import { clockTime, dayTime } from "@/adapter/in/components/date-time"

const MINUTE = 60_000

// The duration Extend adds, and how long before the end to start notifying
export const EXTEND_MS = 30 * MINUTE
export const ENDING_SOON_MS = 5 * MINUTE

// The time of "18:30" occurring next after now. null if unreadable.
export function untilAt(clock: string, now: number): number | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(clock.trim())
  if (!match) return null
  const at = new Date(now)
  at.setHours(Number(match[1]), Number(match[2]), 0, 0)
  if (at.getTime() <= now) at.setDate(at.getDate() + 1)
  return at.getTime()
}

// The expiry time ("at 18:30", "tomorrow at 18:30"). Choosing a past time means the next day, so
// the date is always written when it differs.
export function deadlineText(until: number, now: number): string {
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  return new Date(until).toDateString() === tomorrow.toDateString()
    ? `tomorrow at ${clockTime(until)}`
    : `at ${dayTime(until, now)}`
}

// The remaining duration ("28 min", "1 h 5 min"). The drawing clock advances every 10 seconds, so
// round, to avoid showing "31 min" right after choosing.
// Below a minute it is not over yet, so write 1 min.
export function leftText(until: number, now: number): string {
  const minutes = Math.max(1, Math.round((until - now) / MINUTE))
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return `${Math.floor(minutes / 60)} h${rest === 0 ? "" : ` ${rest} min`}`
}
