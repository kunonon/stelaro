import { useMemo, useRef } from "react"
import { heldKey, heldRefusals } from "@/adapter/in/hooks/held-refusals"
import type { KeyedLogLine } from "@/adapter/in/hooks/log-follow"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { type EventWindow, logEventLines } from "@/domain/log-events"
import type { LogSource } from "@/domain/log-sources"
import { EVENT_KIND, type ResourceTable } from "@/domain/resource"
import { EVENT_FIELDS } from "@/domain/workload-events"

interface NamespaceEvents {
  namespace: string
  table: ResourceTable | null
  // Reason it could not be read.
  error: string
}

// Says that events may no longer remain if logs from before this are being read (milliseconds). The
// retention period depends on the cluster's configuration (--event-ttl of kube-apiserver; 1 hour by
// default) and cannot be known from here.
const EVENT_TTL_MS = 60 * 60 * 1000

const NO_LINES: readonly KeyedLogLine[] = []

// Pod events interleaved in the logs. Reading per Pod takes many requests, so reads the Pod events
// of the namespace in one list and keeps only those of the followed Pods. Re-reads every 10 seconds
// while they are shown (active). Failure to read does not affect the logs. A namespace without
// permission (403) is not resent until Refresh or a reconnect.
export function useLogEvents(
  {
    api,
    connectionId,
    reconnects,
    refusals,
    brief,
  }: Pick<
    DetailContext,
    "api" | "connectionId" | "reconnects" | "refusals" | "brief"
  >,
  {
    on,
    active,
    sources,
    windowOf,
    from,
  }: {
    on: boolean
    active: boolean
    // Targets being followed (or that have been followed).
    sources: readonly LogSource[]
    // Time range in which that Pod's events are shown. null if they are not shown.
    windowOf: (source: LogSource) => EventWindow | null
    // Start time of the logs that were read.
    from: string | null
  },
) {
  const namespaces = [
    ...new Set(sources.map(({ namespace }) => namespace)),
  ].sort()
  const held = heldRefusals(refusals, reconnects)
  const eventsOf = (namespace: string) => `log events ${namespace}`
  const readEvents = async (namespace: string): Promise<NamespaceEvents> => {
    const outcome = await held(eventsOf(namespace), () =>
      api.readObjects(connectionId, EVENT_KIND, {
        namespace,
        fieldSelector: "involvedObject.kind=Pod",
        fields: EVENT_FIELDS,
      }),
    )
    return outcome.kind === "read"
      ? { namespace, table: outcome.table, error: "" }
      : { namespace, table: null, error: outcome.error }
  }
  // Keeps the events read before, even while a re-read fails.
  const last = useRef(new Map<string, ResourceTable>())
  const { value, readAt, refresh } = useRead<{ found: NamespaceEvents[] }>(
    on && namespaces.length > 0
      ? async () => ({
          kind: "read",
          readAt: Date.now(),
          found: (await Promise.all(namespaces.map(readEvents))).map(
            (result) => {
              if (result.table) last.current.set(result.namespace, result.table)
              return {
                ...result,
                table:
                  result.table ?? last.current.get(result.namespace) ?? null,
              }
            },
          ),
        })
      : null,
    {
      key: `${connectionId}/${namespaces.join()}`,
      every: "10s",
      active,
      reloads: reconnects,
    },
  )
  const found = on ? value?.found : undefined

  // Uses the same row for the same event across re-reads (so that unchanged rows are not redrawn).
  // Keys are negative numbers so that they do not collide with the line numbers of arriving logs.
  const lines = useRef(new Map<string, KeyedLogLine>())
  const wanted = JSON.stringify(
    sources.map((source) => [source.uid, windowOf(source)]),
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: targets and ranges are gathered into wanted
  const shown = useMemo<readonly KeyedLogLine[]>(() => {
    const byUid = new Map(sources.map((source) => [source.uid, source]))
    const all = (found ?? []).flatMap(({ table }) =>
      table ? logEventLines(table, byUid, windowOf) : [],
    )
    if (all.length === 0) return NO_LINES
    return all
      .sort((a, b) => ((a.time ?? "") < (b.time ?? "") ? -1 : 1))
      .map(({ id, ...line }) => {
        const before = lines.current.get(id)
        if (
          before &&
          JSON.stringify(before.divider) === JSON.stringify(line.divider) &&
          before.source.group === line.source.group
        )
          return before
        const keyed = { ...line, key: before?.key ?? -lines.current.size - 1 }
        lines.current.set(id, keyed)
        return keyed
      })
  }, [found, wanted])

  const note = (failures: string[]) => failures.join("\n")
  return {
    lines: shown,
    // Reason it could not be read.
    error: note(
      (found ?? []).flatMap(({ namespace, error }) =>
        error
          ? [
              `Could not read the pod events${namespaces.length > 1 ? ` in ${namespace}` : ""}: ${brief(error)}`,
            ]
          : [],
      ),
    ),
    // Notice that the list was cut off at the limit.
    limit: note(
      (found ?? []).flatMap(({ namespace, table }) =>
        table?.truncated
          ? [
              `Only the first ${table.rows.length.toLocaleString("en-US")} pod events${namespaces.length > 1 ? ` in ${namespace}` : ""} were read, so some may be missing.`,
            ]
          : [],
      ),
    ),
    // Whether the start of the read logs is old enough that events from that time may no longer
    // remain.
    expired:
      on &&
      readAt !== null &&
      from !== null &&
      readAt - Date.parse(from) > EVENT_TTL_MS,
    refresh: () => {
      for (const namespace of namespaces)
        refusals.delete(heldKey(reconnects, eventsOf(namespace)))
      refresh()
    },
  }
}
