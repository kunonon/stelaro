import { useMemo } from "react"
import { objectReader, readListed } from "@/adapter/in/hooks/object-reader"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { record } from "@/domain/json"
import type { Listed } from "@/domain/read-note"
import { NAMESPACE_KIND, POD_KIND, SERVICE_KIND } from "@/domain/resource"
import {
  MONITORING_GROUP,
  type Monitor,
  monitorOf,
  needsNamespaceLabels,
  needsPods,
  PROMETHEUS_FIELDS,
  SCRAPE_POD_FIELDS,
  SCRAPE_SERVICE_FIELDS,
  scrapeStages,
} from "@/domain/scrape-path"
import { labelsOf } from "@/domain/service-ports"

const NOT_READ: Listed = { items: null, error: "", truncated: false }

async function readScrapePath(context: DetailContext, monitor: Monitor) {
  const reader = objectReader(context)
  const prometheuses = await Promise.all(
    (["Prometheus", "PrometheusAgent"] as const).map(async (kind) => ({
      kind,
      ...(await readListed(
        context,
        reader,
        { group: MONITORING_GROUP, kind },
        { fields: PROMETHEUS_FIELDS },
      )),
    })),
  )
  let namespaceLabels: Record<string, string> | null = null
  let namespaceError = ""
  if (
    needsNamespaceLabels(
      monitor,
      prometheuses.flatMap(({ items }) => items ?? []),
    )
  ) {
    const check = await reader.one(
      { kind: NAMESPACE_KIND, namespace: null, name: monitor.namespace },
      ["metadata/labels"],
    )
    if (check.state === "found")
      namespaceLabels = labelsOf(record(record(check.object).metadata).labels)
    else
      namespaceError =
        check.state === "unknown" ? check.reason : "it was not found"
  }
  // Prometheus may be configured to ignore namespaceSelector, so its own namespace is always read.
  const namespaces = monitor.namespaces && [
    ...new Set([...monitor.namespaces, monitor.namespace]),
  ]
  const read = async (
    kind: typeof POD_KIND,
    fields: readonly string[],
  ): Promise<Listed> => {
    if (!namespaces) return reader.many(kind, { fields })
    const lists = await Promise.all(
      namespaces.map((namespace) => reader.many(kind, { namespace, fields })),
    )
    return {
      items: lists.every(({ items }) => items === null)
        ? null
        : lists.flatMap(({ items }) => items ?? []),
      error: lists.find(({ error }) => error)?.error ?? "",
      truncated: lists.some(({ truncated }) => truncated),
    }
  }
  const [candidates, pods] = await Promise.all([
    monitor.kind === "ServiceMonitor"
      ? read(SERVICE_KIND, SCRAPE_SERVICE_FIELDS)
      : read(POD_KIND, SCRAPE_POD_FIELDS),
    monitor.kind === "ServiceMonitor" && needsPods(monitor)
      ? read(POD_KIND, SCRAPE_POD_FIELDS)
      : NOT_READ,
  ])
  return {
    prometheuses,
    namespaceLabels,
    namespaceError,
    candidates,
    pods,
  }
}

// Stage of whether a ServiceMonitor or PodMonitor reaches collection. null for other kinds.
export function useScrapePath(context: DetailContext) {
  const { object, live, reconnects, refusals, isOpen, brief } = context
  const monitor = useMemo(() => monitorOf(object), [object])
  const waiting = context.kindList.unread && !context.kindList.error
  const scrape = useRead(
    monitor && !waiting && isOpen("scrape-path", true)
      ? async () => ({
          kind: "read" as const,
          readAt: Date.now(),
          ...(await readScrapePath(context, monitor)),
        })
      : null,
    {
      // Re-reads when the scope to read changes. Stage judgments are rebuilt from the current
      // object.
      key: JSON.stringify([
        context.connectionId,
        monitor?.uid,
        monitor?.namespaces,
        monitor && needsPods(monitor),
      ]),
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  if (!monitor) return null
  const briefed = <T extends Listed>(listed: T): T => ({
    ...listed,
    error: brief(listed.error),
  })
  const { value } = scrape
  return {
    path:
      value &&
      scrapeStages({
        monitor,
        prometheuses: value.prometheuses.map(briefed),
        namespaceLabels: value.namespaceLabels,
        namespaceError: brief(value.namespaceError),
        candidates: briefed(value.candidates),
        pods: briefed(value.pods),
      }),
    loading: scrape.loading,
    readAt: scrape.readAt,
    error: brief(scrape.error),
    refresh: () => {
      refusals.clear()
      scrape.refresh()
    },
  }
}

export type ScrapePathValue = NonNullable<ReturnType<typeof useScrapePath>>
