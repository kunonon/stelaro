import { useMemo } from "react"
import { readObjectsScoped } from "@/adapter/in/hooks/read-scoped"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { useRead } from "@/adapter/in/hooks/useRead"
import { deploymentsOf } from "@/domain/argo-cd"
import { scopeKey } from "@/domain/namespace-scope"
import { APPLICATION_KIND, isSameKind, resourceRefOf } from "@/domain/resource"
import { listFieldsOf } from "@/domain/row-fields"

// Reads only the items used by history and the latest operation. The source's helm values and so on
// are not passed to the UI.
const SOURCE = ["repoURL", "path", "chart"]
const FIELDS = [
  "metadata/name",
  "metadata/namespace",
  "spec/destination",
  "spec/revisionHistoryLimit",
  "status/history/id",
  "status/history/revision",
  "status/history/revisions",
  "status/history/deployedAt",
  "status/history/deployStartedAt",
  "status/history/initiatedBy",
  ...SOURCE.map((key) => `status/history/source/${key}`),
  ...SOURCE.map((key) => `status/history/sources/${key}`),
  "status/operationState/phase",
  "status/operationState/startedAt",
  "status/operationState/finishedAt",
  "status/operationState/operation/initiatedBy",
  "status/operationState/operation/sync/dryRun",
  "status/operationState/syncResult/revision",
  "status/operationState/syncResult/revisions",
  ...SOURCE.map((key) => `status/operationState/syncResult/source/${key}`),
  ...SOURCE.map((key) => `status/operationState/syncResult/sources/${key}`),
]

// The "Deployments" view of the Application list. Merges the deployment history of all Applications
// into one timeline.
// Not re-read on time; read when selected and on Refresh.
export function useDeploymentsView({
  api,
  connectionId,
  kind,
  kinds,
  scope,
  filter,
  live,
  reconnects,
  isShown,
  openDetail,
  brief,
}: ListViewContext) {
  const offered = isSameKind(kind, APPLICATION_KIND)
  const shown = offered && isShown("deployments")
  const read = useRead(
    shown
      ? () =>
          readObjectsScoped(api, connectionId, APPLICATION_KIND, scope, {
            // Also read the list's fields so that the search's deleting= works on this table too
            fields: [...FIELDS, ...listFieldsOf(APPLICATION_KIND)],
          })
      : null,
    {
      key: `${connectionId}/${scopeKey(scope)}`,
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  const table = read.value?.table ?? null
  const matched = useMemo(() => table && filter(table).rows, [table, filter])
  const rows = useMemo(
    () => matched && deploymentsOf(matched.map((row) => row.object)),
    [matched],
  )

  if (!offered) return null
  const openRelated: OpenRelated = (related) => {
    const target = resourceRefOf(kinds, related)
    return target && (() => openDetail(target))
  }
  return {
    label: "Deployments",
    disabled: null,
    refresh: read.refresh,
    readAt: read.readAt,
    rows,
    // Whether there are Applications excluded by the search
    narrowed: (matched?.length ?? 0) < (table?.rows.length ?? 0),
    truncated: table?.truncated ?? false,
    gaps: (read.value?.gaps ?? []).map((gap) => ({
      ...gap,
      reason: brief(gap.reason),
    })),
    error: brief(read.error),
    openRelated,
  }
}

export type DeploymentsViewValue = NonNullable<
  ReturnType<typeof useDeploymentsView>
>
