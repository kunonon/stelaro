// The kinds, range and narrowing to read when running one search once on each connected cluster.
import { sameKindIn } from "@/domain/elsewhere"
import { ANNOTATION_COLUMN } from "@/domain/key-columns"
import { derivedColumns } from "@/domain/last-exit"
import { ALL_NAMESPACES, type NamespaceScope } from "@/domain/namespace-scope"
import {
  type ResourceKind,
  type SearchGroup,
  searchableKinds,
} from "@/domain/resource"
import {
  exactNamespaces,
  filterTable,
  kindNamed,
  parseQuery,
  type Query,
  withKind,
  withoutExactNamespace,
  writtenKind,
} from "@/domain/search-query"

export interface ClusterPlan {
  // The search text. The kind= value is rewritten to that cluster's spelling of the kind.
  text: string
  kinds: readonly ResourceKind[]
  // Whether the search decides on one kind.
  single: boolean
  // The namespace to read. "All" for non-namespaced kinds.
  scope: NamespaceScope
}

// kind is the kind the search decides. If the kind is not in the original cluster, the name as
// written. null if undecided.
// Returns null if that kind is not in kinds (the kinds of the cluster examined).
export function clusterPlan(
  text: string,
  kind: ResourceKind | string | null,
  kinds: readonly ResourceKind[],
): ClusterPlan | null {
  const scope = exactNamespaces(parseQuery(text)) ?? ALL_NAMESPACES
  if (kind === null)
    return {
      text,
      kinds: searchableKinds(kinds).filter(
        ({ namespaced }) => namespaced || scope.length === 0,
      ),
      single: false,
      scope,
    }
  const found =
    typeof kind === "string" ? kindNamed(kinds, kind) : sameKindIn(kinds, kind)
  if (!found) return null
  return {
    text: withKind(text, writtenKind(kinds, found)),
    kinds: [found],
    single: true,
    scope: found.namespaced ? scope : ALL_NAMESPACES,
  }
}

// The lower bound of the number of list requests. Kinds with many items add more for further pages.
export const requestCount = ({ kinds, single, scope }: ClusterPlan) =>
  kinds.length * (single ? Math.max(1, scope.length) : 1)

// Filters the read table by the search. Column names read as fields are, like the all-kinds search,
// columns present in any read table.
export function clusterMatches(
  { text, single }: ClusterPlan,
  tables: readonly SearchGroup[],
  annotationsOf: (kind: ResourceKind) => readonly string[],
): { query: Query; groups: SearchGroup[] } {
  const columns = new Set(
    tables.flatMap(({ kind, table }) => [
      ...table.columns,
      ...(table.wideColumns ?? []),
      ...derivedColumns(kind).map(({ name }) => name),
      ...annotationsOf(kind).map((key) => ANNOTATION_COLUMN + key),
    ]),
  )
  const query = parseQuery(text, [...columns])
  const groups = tables
    .map(({ kind, table }) => ({
      kind,
      table: filterTable(
        table,
        kind,
        single && !kind.namespaced ? withoutExactNamespace(query) : query,
      ),
    }))
    .filter(({ table }) => table.rows.length > 0)
  return { query, groups }
}
