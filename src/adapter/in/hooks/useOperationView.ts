import { useCallback, useMemo, useState } from "react"
import type { ConnectionOrigin } from "@/domain/kubectl"
import {
  clusterKey,
  clustersOf,
  keptNotes,
  logRows,
  type Operation,
  type OperationCluster,
  type OperationFilter,
  operationsMarkdown,
} from "@/domain/operation"
import { type ConnectionTarget, shortContextName } from "@/domain/tabs"

// Origin of a connection and the tab title. Also used for records after the tab is closed, so
// remembered by connection ID.
export interface OperationOrigin extends ConnectionOrigin {
  // With a distinguishing mark added if there is a tab with the same name.
  title: string
}

export type OperationOrigins = ReadonlyMap<string, OperationOrigin>

// Adds the connections of open tabs. Those of closed tabs remain. Returns the same value if nothing
// changed.
export function rememberOrigins(
  known: OperationOrigins,
  tabs: readonly {
    connectionId: string
    title: string
    context: string
    target: ConnectionTarget | null
  }[],
): OperationOrigins {
  const fresh = tabs.flatMap(({ connectionId, title, context, target }) => {
    if (!target) return []
    const { source, awsProfile } = target
    const before = known.get(connectionId)
    return before?.title === title
      ? []
      : [[connectionId, { title, context, source, awsProfile }] as const]
  })
  return fresh.length === 0 ? known : new Map([...known, ...fresh])
}

const NONE: ReadonlySet<string> = new Set()

// Filter and selection of the Operation Log. Held by the component that opens and closes the lower
// area, so that they remain after closing and reopening.
export function useOperationView(
  operations: readonly Operation[],
  origins: OperationOrigins,
) {
  const [filter, setFilter] = useState<OperationFilter>("all")
  const [cluster, setCluster] = useState<OperationCluster | null>(null)
  const [open, setOpen] = useState(NONE)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [reveal, setReveal] = useState<{ key: string } | null>(null)
  const revealed = useCallback(() => setReveal(null), [])
  const rows = useMemo(
    () => logRows(operations, { filter, cluster, open }),
    [operations, filter, cluster, open],
  )
  const titleOf = ({ connectionId, context }: OperationCluster) =>
    (connectionId && origins.get(connectionId)?.title) || context
  // The selected cluster stays in the options even after its records are pushed out.
  const found = clustersOf(operations)
  const clusters =
    cluster && !found.some((at) => clusterKey(at) === clusterKey(cluster))
      ? [...found, cluster]
      : found
  return {
    filter,
    setFilter,
    clusters: clusters.map((at) => {
      const title = titleOf(at)
      return {
        value: clusterKey(at),
        // The distinguishing mark comes after the context name, so only the name part is shortened.
        label: title.startsWith(at.context)
          ? shortContextName(at.context) + title.slice(at.context.length)
          : title,
        title,
      }
    }),
    cluster: cluster ? clusterKey(cluster) : "",
    setCluster: (value: string) =>
      setCluster(clusters.find((at) => clusterKey(at) === value) ?? null),
    filtered: filter !== "all" || cluster !== null,
    rows,
    selectedKey,
    select: setSelectedKey,
    toggle: (batchId: string) =>
      setOpen((current) => {
        const next = new Set(current)
        if (!next.delete(batchId)) next.add(batchId)
        return next
      }),
    reveal,
    revealed,
    // Shows and selects the record. Clears the filter if it hides it, and expands the batch if it
    // is inside one.
    show: (id: number) => {
      const operation = operations.find((operation) => operation.id === id)
      if (!operation) return
      const key = String(id)
      const { batch } = operation
      if (batch) setOpen((current) => new Set([...current, batch.id]))
      const visible = logRows([operation], {
        filter,
        cluster,
        open: new Set(batch ? [batch.id] : []),
      })
      if (visible.length === 0) {
        setFilter("all")
        setCluster(null)
      }
      setReveal({ key })
    },
    markdown: (time: (at: number) => string) =>
      operationsMarkdown(rows, {
        notes: keptNotes(operations, filter),
        time,
        clusterOf: ({ connectionId, context }) =>
          context === null ? "" : titleOf({ connectionId, context }),
      }),
  }
}
