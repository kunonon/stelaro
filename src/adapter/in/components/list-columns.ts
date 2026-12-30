import { claimColumns } from "@/adapter/in/components/claim-columns"
import { cronJobColumns } from "@/adapter/in/components/cron-job-columns"
import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import { namespaceColumns } from "@/adapter/in/components/namespace-columns"
import { nodeColumns } from "@/adapter/in/components/node-columns"
import { quotaColumns } from "@/adapter/in/components/quota-columns"
import type { ListColumns } from "@/adapter/in/hooks/useListColumns"

// Turns the values of useListColumns into columns added to the list. Add one line per kind.
export const listColumns = (values: ListColumns): ExtraColumn[] => [
  ...(values.nodes ? nodeColumns(values.nodes) : []),
  ...(values.namespaces ? namespaceColumns(values.namespaces) : []),
  ...(values.cronJobs ? cronJobColumns(values.cronJobs) : []),
  ...(values.quotas ? quotaColumns(values.quotas) : []),
  ...(values.claims ? claimColumns(values.claims) : []),
]
