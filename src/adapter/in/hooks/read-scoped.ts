import type { NamespaceGap, NamespaceScope } from "@/domain/namespace-scope"
import { isForbidden, RefusedError } from "@/domain/refused"
import type { ResourceKind, ResourceTable } from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

// Number read concurrently. Sending as many as there are kinds or namespaces at once would deliver
// that many requests to the API server together.
export const READ_CONCURRENCY = 6

export interface Progress {
  done: number
  total: number
}

// Runs tasks in order, at most limit concurrently, and returns all results in the same form as
// Promise.allSettled.
// Once stopped becomes true, tasks not yet started are not started (returned incomplete, on the
// premise that the results are not used).
// onProgress receives the done and total counts before starting and after each one (to show "34 of
// 100" while waiting).
export function settleLimited<T>(
  tasks: (() => Promise<T>)[],
  stopped: () => boolean = () => false,
  limit = READ_CONCURRENCY,
  onProgress: (progress: Progress) => void = () => {},
): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = []
  let next = 0
  let done = 0
  const total = tasks.length
  onProgress({ done, total })
  const work = async () => {
    while (next < tasks.length && !stopped()) {
      const at = next
      next += 1
      try {
        results[at] = { status: "fulfilled", value: await tasks[at]() }
      } catch (reason) {
        results[at] = { status: "rejected", reason }
      }
      done += 1
      onProgress({ done, total })
    }
  }
  return Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, work),
  ).then(() => results)
}

// Tables read per namespace, merged into one table
export interface ScopedTable {
  table: ResourceTable
  // Namespaces that could not be read, and why. Includes ones rejected before and not requested
  // this time.
  // Only namespaces not listed here are read (rows of namespaces listed here are not gone; they are
  // unread).
  gaps: NamespaceGap[]
  // Namespaces cut off at the count limit. Empty when read with one URL (table.truncated tells).
  cappedIn: string[]
}

// Reads the list of a scope: one URL for all or one, and per-namespace URLs merged into one table
// for two or more.
// refused is the memory of rejected (403) namespaces and reasons. Those in it are not requested,
// and newly rejected ones are added.
// For handling of read failures, see combineScoped.
export async function readScoped(
  scope: NamespaceScope,
  read: (namespace: string | undefined) => Promise<ResourceTable>,
  refused: Map<string, string>,
  stopped?: () => boolean,
): Promise<ScopedTable> {
  if (scope.length < 2)
    return { table: await read(scope[0]), gaps: [], cappedIn: [] }
  const asked = scope.filter((namespace) => !refused.has(namespace))
  const results = await settleLimited(
    asked.map((namespace) => () => read(namespace)),
    stopped,
  )
  return combineScoped(
    scope,
    new Map(results.map((result, at) => [asked[at], result])),
    refused,
  )
}

// Merges results read per namespace. Namespaces missing from results were not requested because
// refused remembers them.
// If some cannot be read, they go into gaps and what was read is returned. If none can be read,
// throws the reason (the rejection reason if any was rejected).
export function combineScoped(
  scope: NamespaceScope,
  results: ReadonlyMap<string, PromiseSettledResult<ResourceTable>>,
  refused: Map<string, string>,
): ScopedTable {
  const tables: [string, ResourceTable][] = []
  const causes: unknown[] = []
  const gaps: NamespaceGap[] = []
  for (const namespace of scope) {
    const result = results.get(namespace)
    if (result?.status === "fulfilled") {
      tables.push([namespace, result.value])
      continue
    }
    const cause =
      result?.reason ?? new RefusedError(403, refused.get(namespace) ?? "")
    if (isForbidden(cause)) refused.set(namespace, String(cause))
    causes.push(cause)
    gaps.push({ namespace, reason: String(cause) })
  }
  if (tables.length === 0) throw causes.find(isForbidden) ?? causes[0]
  return {
    table: mergeTables(tables),
    gaps,
    cappedIn: tables.flatMap(([namespace, table]) =>
      table.truncated ? [namespace] : [],
    ),
  }
}

// Columns are aligned to the first table (if a CRD's printer columns change while reading, tables
// can differ).
// Keys of rows without uid are positions within the table, so the namespace is added to keep them
// distinct.
export function mergeTables(
  tables: readonly (readonly [string, ResourceTable])[],
): ResourceTable {
  const [[, first]] = tables
  const same = (a: readonly string[] = [], b: readonly string[] = []) =>
    a.length === b.length && a.every((name, at) => name === b[at])
  const aligned = (
    cells: readonly string[] | undefined,
    from: readonly string[] = [],
    to: readonly string[] = [],
  ) => to.map((name) => cells?.[from.indexOf(name)] ?? "")
  return {
    ...first,
    truncated: tables.some(([, table]) => table.truncated),
    rows: tables.flatMap(([namespace, table]) => {
      const shares =
        same(table.columns, first.columns) &&
        same(table.wideColumns, first.wideColumns)
      return table.rows.map((row) => {
        const key = /^\d+$/.test(row.key) ? `${namespace}/${row.key}` : row.key
        if (shares) return key === row.key ? row : { ...row, key }
        return {
          ...row,
          key,
          cells: aligned(row.cells, table.columns, first.columns),
          wideCells: aligned(
            row.wideCells,
            table.wideColumns,
            first.wideColumns,
          ),
        }
      })
    }),
  }
}

// Reads the same scope as the list. When narrowed to 2 or more namespaces, reads per namespace and
// merges into one table.
export async function readObjectsScoped(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  kind: ResourceKind,
  scope: NamespaceScope,
  query: { fieldSelector?: string; fields: readonly string[] },
) {
  let readAt = Date.now()
  let refusal: Extract<ReadOutcome<object>, { kind: "refused" }> | undefined
  const read = async (namespace: string | undefined) => {
    const outcome = await api.readObjects(connectionId, kind, {
      ...query,
      namespace,
    })
    if (outcome.kind === "refused") {
      refusal ??= outcome
      throw new RefusedError(outcome.code, outcome.error)
    }
    readAt = Math.min(readAt, outcome.readAt)
    return outcome.table
  }
  try {
    const found = await readScoped(scope, read, new Map())
    return { kind: "read" as const, readAt, ...found }
  } catch (cause) {
    // None could be read. Also tells whether the failure may be retried.
    if (refusal) return refusal
    throw cause
  }
}
