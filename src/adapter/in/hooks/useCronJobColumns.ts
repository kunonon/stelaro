import type { ListColumnContext } from "@/adapter/in/hooks/useListColumns"
import { CRON_JOB_KIND } from "@/domain/cronjob-runs"
import { isSameKind } from "@/domain/resource"

// The Last success and Next run columns of the CronJob list. Decided only from items on the row;
// sends no requests.
export const useCronJobColumns = ({ kind, now, readAt }: ListColumnContext) =>
  isSameKind(kind, CRON_JOB_KIND)
    ? {
        now,
        readAt,
        refresh: () => {},
        usageNote: null,
        notes: [],
        columns: [],
      }
    : null

export type CronJobColumns = NonNullable<ReturnType<typeof useCronJobColumns>>
