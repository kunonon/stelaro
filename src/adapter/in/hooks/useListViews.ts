import { useState } from "react"
import { useAllocationView } from "@/adapter/in/hooks/useAllocationView"
import { useDeploymentsView } from "@/adapter/in/hooks/useDeploymentsView"
import type { DetailEntry } from "@/adapter/in/hooks/useDetailPane"
import type { KindListState } from "@/adapter/in/hooks/useManagedBy"
import { usePodCausesView } from "@/adapter/in/hooks/usePodCausesView"
import { useRequestsView } from "@/adapter/in/hooks/useRequestsView"
import { useUnusedView } from "@/adapter/in/hooks/useUnusedView"
import { useUpgradeView } from "@/adapter/in/hooks/useUpgradeView"
import { useWarningsView } from "@/adapter/in/hooks/useWarningsView"
import type { NamespaceScope } from "@/domain/namespace-scope"
import {
  kindKey,
  type ResourceKind,
  type ResourceRef,
  type ResourceTable,
} from "@/domain/resource"
import type { ServerVersion } from "@/domain/server-version"
import type { ClusterApi } from "@/port/cluster-api"

// What the list view hooks receive.
export interface ListViewContext {
  api: ClusterApi
  connectionId: string
  // The kind shown in the list.
  kind: ResourceKind
  kinds: readonly ResourceKind[]
  // Whether the list of kinds was read. Decides whether a kind missing from kinds is really absent.
  kindList: KindListState
  // The displayed list. When filtered by search, the filtered one.
  table: ResourceTable | null
  // The name when the list is narrowed to one namespace. null if not narrowed or narrowed to two or
  // more.
  namespace: string | null
  // Filters a table with the same search conditions as the list. Used for tables a view read
  // itself.
  filter: (table: ResourceTable) => ResourceTable
  // Scope the list is read in. Empty means all.
  scope: NamespaceScope
  // Whether the list is on screen. Does not read while it is not.
  live: boolean
  reconnects: number
  // Whether that view is selected. Does not read if not selected. Also does not read while
  // returning disabled, because the table is shown.
  isShown: (id: string) => boolean
  openDetail: (target: ResourceRef, expected?: DetailEntry["expected"]) => void
  // API server version read at connection time. null if unknown.
  version?: ServerVersion | null
  // Shortens the failure reason if it is already shown on the connection row.
  brief: (reason: string) => string
}

// The part of a view's value that the container uses.
export interface ListViewFrame {
  label: string
  // Reason it cannot be selected now.
  disabled?: string | null
  // Re-read together with the list's Refresh.
  refresh?: () => void
  // Time of the table the view read itself. Not passed by views that only regroup the displayed
  // list.
  readAt?: number | null
}

export interface ListViewChoice {
  // Selectable views. Empty if there is none besides List.
  options: { id: string; label: string; disabled?: string | null }[]
  // The selected view. list for the table.
  value: string
  onChange: (id: string) => void
}

// Registry of views. To add one, create a hook in hooks/use<Topic>View.ts and add 1 line here (id:
// useXxxView(context)), plus 1 line in components/list-views/ListView.tsx that draws it. Returns
// null for kinds it does not apply to.
function useRegisteredViews(context: ListViewContext) {
  return {
    causes: usePodCausesView(context),
    warnings: useWarningsView(context),
    allocation: useAllocationView(context),
    upgrade: useUpgradeView(context),
    requests: useRequestsView(context),
    deployments: useDeploymentsView(context),
    unused: useUnusedView(context),
  }
}

type RegisteredViews = ReturnType<typeof useRegisteredViews>
export type ListViews = Record<string, ListViewFrame | null> & {
  [Id in keyof RegisteredViews]?:
    | (ListViewFrame & NonNullable<RegisteredViews[Id]>)
    | null
}

// Views of the same kind other than the table. The selected view is remembered per kind only while
// the tab is open.
export function useListViews(
  context: Omit<ListViewContext, "isShown">,
  useViews: (context: ListViewContext) => ListViews = useRegisteredViews,
) {
  const key = kindKey(context.kind)
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const views = useViews({ ...context, isShown: (id) => chosen[key] === id })
  const others = Object.entries(views).flatMap(([id, view]) =>
    view ? [{ id, label: view.label, disabled: view.disabled }] : [],
  )
  // If the selected view cannot be selected now, returns to the table. When it becomes selectable
  // again, goes back to the selected view.
  const value =
    others.find(({ id, disabled }) => id === chosen[key] && !disabled)?.id ??
    "list"
  const choice: ListViewChoice = {
    options:
      others.length > 0 ? [{ id: "list", label: "List" }, ...others] : [],
    value,
    onChange: (id) => setChosen((current) => ({ ...current, [key]: id })),
  }
  return {
    choice,
    views,
    refresh: () => views[value]?.refresh?.(),
  }
}
