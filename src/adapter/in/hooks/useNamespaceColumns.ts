import { useMemo } from "react"
import { POD_METRICS_KIND, readMetrics } from "@/adapter/in/hooks/metrics-api"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { ListColumnContext } from "@/adapter/in/hooks/useListColumns"
import { useRead } from "@/adapter/in/hooks/useRead"
import { shownColumns } from "@/domain/columns"
import {
  namespaceTotals,
  PVC_KIND,
  PVC_TOTAL_FIELDS,
  SERVICE_TOTAL_FIELDS,
  TOTAL_COLUMNS,
  TOTAL_WORKLOAD_KINDS,
  type TotalColumn,
  WORKLOAD_TOTAL_FIELDS,
} from "@/domain/namespace-totals"
import { HOLDING_PODS, REQUEST_FIELDS } from "@/domain/pod-requests"
import { unreadNote } from "@/domain/read-note"
import {
  isSameKind,
  LIST_LIMIT,
  NAMESPACE_KIND,
  POD_KIND,
  type ResourceTable,
  SERVICE_KIND,
} from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

// Reads the columns use. Reads only what the shown columns need.
type Source = "pods" | "usage" | "workloads" | "pvcs" | "services"

const SOURCES: Record<TotalColumn, readonly Source[]> = {
  "CPU requests": ["pods"],
  "CPU usage": ["usage"],
  "Memory requests": ["pods"],
  "Memory usage": ["usage"],
  "Running pods": ["pods"],
  Workloads: ["workloads"],
  PVCs: ["pvcs"],
  "Load balancers": ["services"],
  "Last change": ["workloads", "pvcs", "services"],
}

const LABELS: Record<Source, string> = {
  pods: "pods",
  usage: "pod metrics",
  workloads: "workloads",
  pvcs: "PersistentVolumeClaims",
  services: "services",
}

const isColumn = (name: string): name is TotalColumn =>
  (TOTAL_COLUMNS as readonly string[]).includes(name)

// Number of the 5 workload kinds read at once. Together with the other 4 reads, stays within
// READ_CONCURRENCY (6).
const WORKLOAD_CONCURRENCY = 2

// The 5 workload kinds. If even one cannot be read, neither the count nor the last change can be
// shown, so the whole counts as refused.
async function readWorkloads(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
): Promise<ReadOutcome<{ tables: ResourceTable[] }>> {
  const results = await settleLimited(
    TOTAL_WORKLOAD_KINDS.map(
      (kind) => () =>
        api.readObjects(connectionId, kind, { fields: WORKLOAD_TOTAL_FIELDS }),
    ),
    () => false,
    WORKLOAD_CONCURRENCY,
  )
  const outcomes = results.map((result) => {
    if (result.status === "rejected") throw result.reason
    return result.value
  })
  const refused = outcomes.flatMap((o) => (o.kind === "refused" ? [o] : []))
  // If any would not succeed on retry, reports that one (to stop automatic re-reading).
  const failure = refused.find(({ retryable }) => !retryable) ?? refused[0]
  if (failure) return failure
  const read = outcomes.flatMap((o) => (o.kind === "read" ? [o] : []))
  const tables = read.map(({ table }) => table)
  const readAt = Math.min(...read.map((o) => o.readAt))
  return { kind: "read", readAt, tables }
}

// Per-namespace total columns of the Namespace list. Reads only what the shown columns need, every
// 60 seconds. No column is shown by default.
export function useNamespaceColumns({
  api,
  connectionId,
  kind,
  table,
  saved,
  live,
  reloads,
  brief,
}: ListColumnContext) {
  const isNamespace = isSameKind(kind, NAMESPACE_KIND)
  const shown =
    isNamespace && table !== null
      ? shownColumns(table, TOTAL_COLUMNS, saved, TOTAL_COLUMNS).filter(
          isColumn,
        )
      : []
  const needs = new Set(shown.flatMap((name) => SOURCES[name]))
  const options = {
    key: connectionId,
    every: "60s",
    active: live,
    reloads,
  } as const
  const pods = useRead(
    needs.has("pods")
      ? () =>
          api.readObjects(connectionId, POD_KIND, {
            fields: REQUEST_FIELDS,
            fieldSelector: HOLDING_PODS,
          })
      : null,
    options,
  )
  const usage = useRead(
    needs.has("usage")
      ? () =>
          readMetrics(api, connectionId, () =>
            api.readObjects(connectionId, POD_METRICS_KIND, {
              fields: ["containers"],
            }),
          )
      : null,
    options,
  )
  const workloads = useRead(
    needs.has("workloads") ? () => readWorkloads(api, connectionId) : null,
    options,
  )
  const pvcs = useRead(
    needs.has("pvcs")
      ? () =>
          api.readObjects(connectionId, PVC_KIND, { fields: PVC_TOTAL_FIELDS })
      : null,
    options,
  )
  const services = useRead(
    needs.has("services")
      ? () =>
          api.readObjects(connectionId, SERVICE_KIND, {
            fields: SERVICE_TOTAL_FIELDS,
          })
      : null,
    options,
  )
  const reads = { pods, usage, workloads, pvcs, services }
  // Once unreadable, old values are not presented as current.
  const podTable = pods.error ? null : (pods.value?.table ?? null)
  const usageTable = usage.error ? null : (usage.value?.table ?? null)
  const workloadTables = workloads.error
    ? null
    : (workloads.value?.tables ?? null)
  const pvcTable = pvcs.error ? null : (pvcs.value?.table ?? null)
  const serviceTable = services.error ? null : (services.value?.table ?? null)
  const totals = useMemo(
    () =>
      namespaceTotals({
        pods: podTable,
        usage: usageTable,
        workloads: workloadTables,
        pvcs: pvcTable,
        services: serviceTable,
      }),
    [podTable, usageTable, workloadTables, pvcTable, serviceTable],
  )
  if (!isNamespace) return null

  // Columns being read for the first time.
  const reading = new Set(
    shown.filter((name) =>
      SOURCES[name].some(
        (source) => !reads[source].value && !reads[source].error,
      ),
    ),
  )
  const truncated = [
    podTable?.truncated && "pods",
    usageTable?.truncated && "pod metrics",
    ...(workloadTables ?? []).map(
      (found, at) => found.truncated && TOTAL_WORKLOAD_KINDS[at].label,
    ),
    pvcTable?.truncated && "PersistentVolumeClaims",
    serviceTable?.truncated && "services",
  ].filter((what): what is string => typeof what === "string")
  const notes = [
    ...(Object.keys(reads) as Source[]).flatMap((source) => {
      const { error } = reads[source]
      return source === "usage" || !needs.has(source) || !error
        ? []
        : [unreadNote(LABELS[source], brief(error))]
    }),
    ...(truncated.length > 0
      ? [
          `Only the first ${LIST_LIMIT.toLocaleString("en-US")} of these were read: ${truncated.join(", ")}. Sums marked + are partial, and counts are Unknown.`,
        ]
      : []),
    ...(needs.has("pods") && shown.some((name) => name.endsWith("requests"))
      ? ["(n unset) is the number of containers without that request."]
      : []),
    ...(shown.includes("Last change")
      ? [
          "Last change is an estimate from workloads, Services and PersistentVolumeClaims. Updates to status and scale, and other kinds, are not counted.",
        ]
      : []),
  ]
  return {
    columns: shown,
    totals,
    reading,
    usageError: usage.error,
    // On a cluster without usage metrics, does not show the usage columns and writes only the
    // reason.
    usageNote:
      needs.has("usage") && usage.error
        ? `Usage of pods is not available: ${brief(usage.error)}`
        : null,
    notes,
    refresh: () => {
      for (const read of Object.values(reads)) read.refresh()
    },
  }
}

export type NamespaceColumns = NonNullable<
  ReturnType<typeof useNamespaceColumns>
>
