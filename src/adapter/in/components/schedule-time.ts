import { localTime } from "@/adapter/in/components/date-time"
import { zonedTime, zoneOffset } from "@/domain/cron"

// 2026-12-24 09:00 on this device's clock. Scheduled seconds are always 0, so they are omitted.
export const localMinute = (at: number): string =>
  localTime(new Date(at).toISOString()).slice(0, -3)

// Puts a scheduled time side by side in the CronJob's time zone and this device's
export const bothTimes = (zone: string, at: number): string =>
  `${zonedTime(zone, at)} ${zone} (${localMinute(at)} local time)`

// Consecutive scheduled times. A time that occurs twice on the day DST ends reads the same, so the
// UTC offset is added to tell them apart.
export function listTimes(zone: string, times: readonly number[]): string[] {
  const texts = times.map((at) => bothTimes(zone, at))
  return times.map((at, i) =>
    texts.indexOf(texts[i]) === texts.lastIndexOf(texts[i])
      ? texts[i]
      : `${zonedTime(zone, at)} ${zoneOffset(zone, at)} ${zone} (${localMinute(at)} local time)`,
  )
}
