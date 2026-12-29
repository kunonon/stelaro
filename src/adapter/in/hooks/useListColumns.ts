import { useClaimColumns } from "@/adapter/in/hooks/useClaimColumns"
import { useCronJobColumns } from "@/adapter/in/hooks/useCronJobColumns"
import { useNamespaceColumns } from "@/adapter/in/hooks/useNamespaceColumns"
import { useNodeColumns } from "@/adapter/in/hooks/useNodeColumns"
import { useQuotaColumns } from "@/adapter/in/hooks/useQuotaUse"
import type { NamespaceScope } from "@/domain/namespace-scope"
import type { ResourceKind, ResourceTable } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// What the hooks that add list columns receive.
export interface ListColumnContext {
  api: ClusterApi
  connectionId: string
  // The kind shown in the list.
  kind: ResourceKind
  table: ResourceTable | null
  // Scope the list is read in. Empty means all.
  scope: NamespaceScope
  // Columns for this kind saved in the settings. Reads only for the columns that are shown.
  saved: readonly string[] | undefined
  // Whether the table is on screen. false while another view is selected.
  live: boolean
  // Number of reconnects and of changes in this tab. Re-reads when it advances.
  reloads: number
  // Time up to which row ages were counted.
  now: number
  // Time up to which the list can be said to be current. Advances while connected by watch, and
  // stops while unreadable. null if not yet known.
  readAt: number | null
  // Shortens the failure reason if it is already shown on the connection row.
  brief: (reason: string) => string
}

// Registry of columns. To add one, create a hook in hooks/use<Kind>Columns.ts and add 1 line here,
// plus 1 line in components/list-columns.ts that turns it into a column. Returns null for kinds it
// does not apply to. The value has refresh, which re-reads with the list's Refresh, and the notices
// shown above the list (notes, and the columns they refer to).
export function useListColumns(context: ListColumnContext) {
  return {
    nodes: useNodeColumns(context),
    namespaces: useNamespaceColumns(context),
    cronJobs: useCronJobColumns(context),
    quotas: useQuotaColumns(context),
    claims: useClaimColumns(context),
  }
}

export type ListColumns = ReturnType<typeof useListColumns>
