import { useMemo, useState } from "react"
import { heldRefusals } from "@/adapter/in/hooks/held-refusals"
import { objectReader } from "@/adapter/in/hooks/object-reader"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { record, text } from "@/domain/json"
import {
  containerHistories,
  HISTORY_PARTS,
  type HistoryPart,
  type HistorySpan,
  historyQueries,
  historyRange,
  MONITORING_NAMESPACES,
  missingSeries,
  PROMETHEUS_SERVICE_FIELDS,
  type PrometheusService,
  prometheusServices,
  serviceKey,
} from "@/domain/prometheus"
import type { Listed } from "@/domain/read-note"
import { isSameKind, POD_KIND, SERVICE_KIND } from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

// The ID within the section that remembers whether History is open.
export const HISTORY_ID = "resources:history"

const refused = (error: string): ReadOutcome<never> => ({
  kind: "refused",
  code: null,
  error,
  retryable: false,
})

// Searches for the Prometheus Service. If all namespaces cannot be read, searches only the
// namespaces commonly used for monitoring and its own.
async function findServices(
  context: DetailContext,
): Promise<ReadOutcome<{ services: PrometheusService[]; searched: string[] }>> {
  const reader = objectReader(context)
  const fields = PROMETHEUS_SERVICE_FIELDS
  const all = await reader.many(SERVICE_KIND, { fields })
  const found = (lists: readonly Listed[], searched: string[]) => ({
    kind: "read" as const,
    readAt: Date.now(),
    services: prometheusServices(lists.flatMap(({ items }) => items ?? [])),
    searched,
  })
  if (all.items && !all.truncated) return found([all], [])
  const namespaces = [
    ...new Set([...MONITORING_NAMESPACES, context.target.namespace ?? ""]),
  ].filter(Boolean)
  const lists = await Promise.all(
    namespaces.map(async (namespace) => ({
      namespace,
      ...(await reader.many(SERVICE_KIND, { namespace, fields })),
    })),
  )
  const read = lists.filter(({ items }) => items)
  return read.length === 0
    ? refused(`Could not look for Prometheus: ${all.error || lists[0].error}`)
    : found(
        [all, ...read],
        read.map(({ namespace }) => namespace),
      )
}

// History of the Pod's CPU and memory. Read from Prometheus in the cluster only while History is
// open. null for anything other than Pod.
export function useUsageHistory(context: DetailContext) {
  const {
    api,
    connectionId,
    target: { kind, namespace, name },
    object,
    live,
    reconnects,
    refusals,
    isOpen,
    brief,
  } = context
  const isPod = isSameKind(kind, POD_KIND) && namespace !== null
  const { uid, creationTimestamp } = record(record(object).metadata)
  const [span, setSpan] = useState<HistorySpan>("1h")
  const [picked, setPicked] = useState({ service: "", container: "" })
  const open = isPod && isOpen("resources", true) && isOpen(HISTORY_ID)
  const found = useRead(open ? () => findServices(context) : null, {
    key: JSON.stringify([connectionId, uid]),
    every: "open",
    active: live,
    reloads: reconnects,
  })
  const services = found.value?.services ?? []
  const service =
    services.find((entry) => serviceKey(entry) === picked.service) ??
    services[0]
  const queries = historyQueries(namespace ?? "", name, span)

  const read = async (from: PrometheusService) => {
    const range = historyRange(span, Date.now())
    const send = heldRefusals(refusals, reconnects)
    const ask = (part: HistoryPart) =>
      send(`get services/proxy ${serviceKey(from)}`, () =>
        api.prometheusRange(connectionId, from, queries[part], range),
      )
    // If the first is rejected, the rest will be rejected too, so do not send them.
    const first = await ask("cpu")
    if (first.kind === "refused") return first
    const rest = await Promise.all(
      HISTORY_PARTS.filter((part) => part !== "cpu").map(
        async (part) => [part, await ask(part)] as const,
      ),
    )
    const results: Partial<Record<HistoryPart, unknown>> = { cpu: first.series }
    const failed: { part: HistoryPart; error: string }[] = []
    for (const [part, outcome] of rest)
      if (outcome.kind === "read") results[part] = outcome.series
      else failed.push({ part, error: outcome.error })
    return {
      kind: "read" as const,
      readAt: first.readAt,
      range,
      results,
      failed,
    }
  }
  const history = useRead(open && service ? () => read(service) : null, {
    key: JSON.stringify([
      connectionId,
      uid,
      span,
      service && serviceKey(service),
    ]),
    every: "open",
    active: live,
    reloads: reconnects,
  })
  const { value } = history
  const containers = useMemo(
    () => (value ? containerHistories(value.results) : []),
    [value],
  )
  if (!isPod) return null
  const container =
    containers.find((entry) => entry.name === picked.container) ?? containers[0]
  return {
    span,
    onSpanChange: setSpan,
    services,
    // The namespaces searched when not all namespaces could be searched.
    searched: found.value?.searched ?? [],
    service,
    onServiceChange: (key: string) => setPicked({ ...picked, service: key }),
    containers: containers.map((entry) => entry.name),
    onContainerChange: (next: string) =>
      setPicked({ ...picked, container: next }),
    shown: value &&
      container && {
        ...container,
        from: value.range.start * 1000,
        to: value.range.end * 1000,
        step: value.range.step * 1000,
        // The series is looked up by name, so values of an earlier Pod with the same name are mixed
        // in. Attach the time this Pod started.
        created: Date.parse(text(creationTimestamp)),
        missing: missingSeries(value.results, container.name),
      },
    failed: (value?.failed ?? []).map(({ part, error }) => ({
      part,
      error: brief(error),
    })),
    read: value !== null,
    readAt: history.readAt,
    looking: found.loading,
    loading: history.loading,
    error: brief(found.error || history.error),
    queries: HISTORY_PARTS.map((part) => ({ part, query: queries[part] })),
    refresh: () => {
      refusals.clear()
      found.refresh()
      history.refresh()
    },
  }
}

export type UsageHistoryValue = NonNullable<ReturnType<typeof useUsageHistory>>
