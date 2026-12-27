import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useNow } from "@/adapter/in/hooks/useNow"
import { CRON_JOB_KIND } from "@/domain/cronjob-runs"
import { isSameKind } from "@/domain/resource"

// Schedule section of a CronJob. Decided only from the already read object, sending no requests.
// Time advances every 10 seconds.
export function useScheduleSection({
  target,
  object,
  readAt,
  live,
}: DetailContext) {
  const offered = isSameKind(target.kind, CRON_JOB_KIND) && object !== null
  const { now } = useNow(live && offered)
  return offered
    ? {
        cronJob: object,
        namespace: target.namespace,
        now,
        // Does not treat schedules that passed while not read as delays.
        readAt: readAt ?? now,
        refresh: undefined,
      }
    : null
}

export type ScheduleValue = NonNullable<ReturnType<typeof useScheduleSection>>
