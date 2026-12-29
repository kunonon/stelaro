import { useMemo, useState } from "react"
import { POD_METRICS_KIND, readMetrics } from "@/adapter/in/hooks/metrics-api"
import { readObjectsScoped } from "@/adapter/in/hooks/read-scoped"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { useRead } from "@/adapter/in/hooks/useRead"
import { scopeKey } from "@/domain/namespace-scope"
import { HOLDING_PODS } from "@/domain/pod-requests"
import { cappedNote, namespacesNote } from "@/domain/read-note"
import {
  kindKey,
  POD_KIND,
  REPLICA_SET_KIND,
  resourceRefOf,
} from "@/domain/resource"
import {
  type RequestResource,
  type RequestSort,
  sortedTotals,
  WORKLOAD_POD_FIELDS,
  WORKLOAD_SET_FIELDS,
  WORKLOAD_USAGE_FIELDS,
  workloadRequests,
} from "@/domain/workload-requests"

const WORKLOADS = ["apps/Deployment", "apps/StatefulSet", "apps/DaemonSet"]

// The "Requests" view of the workload list. Requests, limits, usage and slack per container. Not
// re-read on time; read when selected and on Refresh.
export function useRequestsView({
  api,
  connectionId,
  kind,
  kinds,
  scope,
  table,
  live,
  reconnects,
  isShown,
  openDetail,
  brief,
}: ListViewContext) {
  const offered = WORKLOADS.includes(`${kind.group}/${kind.kind}`)
  const shown = offered && isShown("requests")
  const throughSets = offered && kind.kind === "Deployment"
  const options = {
    key: `${connectionId}/${scopeKey(scope)}/${kindKey(kind)}`,
    every: "open",
    active: live,
    reloads: reconnects,
  } as const
  const pods = useRead(
    shown
      ? () =>
          readObjectsScoped(api, connectionId, POD_KIND, scope, {
            fields: WORKLOAD_POD_FIELDS,
            fieldSelector: HOLDING_PODS,
          })
      : null,
    options,
  )
  const usage = useRead(
    shown
      ? () =>
          readMetrics(api, connectionId, () =>
            readObjectsScoped(api, connectionId, POD_METRICS_KIND, scope, {
              fields: WORKLOAD_USAGE_FIELDS,
            }),
          )
      : null,
    options,
  )
  const sets = useRead(
    shown && throughSets
      ? () =>
          readObjectsScoped(api, connectionId, REPLICA_SET_KIND, scope, {
            fields: WORKLOAD_SET_FIELDS,
          })
      : null,
    options,
  )
  const [resource, setResource] = useState<RequestResource>("cpu")
  const [sort, setSort] = useState<RequestSort>("unused")

  const loading =
    (!pods.value && !pods.error) ||
    (!usage.value && !usage.error) ||
    (throughSets && !sets.value && !sets.error)
  const podTable = pods.error ? null : (pods.value?.table ?? null)
  const usageTable = usage.error ? null : (usage.value?.table ?? null)
  const setTable = sets.error ? null : (sets.value?.table ?? null)
  // Namespaces whose Pods or ReplicaSets could not be read.
  const gaps = [...(pods.value?.gaps ?? []), ...(sets.value?.gaps ?? [])]
  const unreadKey = JSON.stringify(gaps.map(({ namespace }) => namespace))
  const failed = pods.error || (throughSets ? sets.error : "")
  const result = useMemo(
    () =>
      !table || !podTable || loading || (throughSets && !setTable)
        ? null
        : workloadRequests({
            workloads: table.rows,
            pods: podTable,
            replicaSets: setTable,
            usage: usageTable,
            resource,
            unread: new Set(JSON.parse(unreadKey)),
          }),
    [
      table,
      podTable,
      setTable,
      usageTable,
      resource,
      unreadKey,
      loading,
      throughSets,
    ],
  )
  if (!offered) return null
  const hasUsage = usageTable !== null
  const openRelated: OpenRelated = (related) => {
    const target = resourceRefOf(kinds, related)
    return target && (() => openDetail(target))
  }
  const notes = [
    ...(podTable?.truncated
      ? [`${cappedNote("pods")} These are partial totals.`]
      : []),
    ...(usageTable?.truncated
      ? [`${cappedNote("pod metrics")} These are partial totals.`]
      : []),
    ...(setTable?.truncated
      ? [`${cappedNote("ReplicaSets")} These are partial totals.`]
      : []),
    ...(gaps.length > 0
      ? [
          `Pods are not counted in ${[...new Set(gaps.map((g) => g.namespace))].join(", ")}: ${brief(gaps[0].reason)}`,
        ]
      : []),
    ...(usage.value?.gaps.length
      ? [
          namespacesNote(
            "pod metrics",
            scope.filter(
              (name) =>
                !usage.value?.gaps.some((gap) => gap.namespace === name),
            ),
          ),
        ]
      : []),
  ]
  return {
    label: "Requests",
    rows: result && sortedTotals(result.rows, sort, hasUsage),
    measuredAt: result?.measuredAt ?? null,
    hasUsage,
    loading: loading || table === null,
    readAt: pods.readAt && Math.min(pods.readAt, sets.readAt ?? pods.readAt),
    error: brief(failed),
    usageNote: usage.error
      ? `Usage is not available, so only requests and limits are shown: ${brief(usage.error)}`
      : null,
    notes,
    resource,
    setResource,
    sort,
    setSort,
    kindLabel: kind.kind,
    openRelated,
    refresh: () => {
      pods.refresh()
      usage.refresh()
      sets.refresh()
    },
  }
}

export type RequestsViewValue = NonNullable<ReturnType<typeof useRequestsView>>
