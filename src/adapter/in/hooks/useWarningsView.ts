import { useMemo, useState } from "react"
import {
  readObjectsScoped,
  type ScopedTable,
} from "@/adapter/in/hooks/read-scoped"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { useRead } from "@/adapter/in/hooks/useRead"
import { type NamespaceScope, scopeKey } from "@/domain/namespace-scope"
import {
  EVENT_KIND,
  isSameKind,
  LIST_LIMIT,
  POD_KIND,
  REPLICA_SET_KIND,
  type ResourceKind,
  type ResourceTable,
  resourceRefOf,
} from "@/domain/resource"
import { listFieldsOf } from "@/domain/row-fields"
import { fieldSelector } from "@/domain/search-query"
import {
  hasOwnerKind,
  isTraceablePod,
  warningGroups,
  workloadNames,
} from "@/domain/warning-groups"
import { EVENT_FIELDS, JOB_KIND } from "@/domain/workload-events"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

const LIMIT = LIST_LIMIT.toLocaleString("en-US")

const OWNER_FIELDS = [
  "metadata/uid",
  "metadata/name",
  "metadata/ownerReferences",
]

// The "Warnings by reason" view of the Events list. Has the API server narrow to Warnings only,
// reads and summarizes them.
// It does not re-read on a timer. It reads on selection and on Refresh.
export function useWarningsView({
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
  const offered = isSameKind(kind, EVENT_KIND)
  const shown = offered && isShown("warnings")
  const options = {
    key: `${connectionId}/${scopeKey(scope)}`,
    every: "open",
    active: live,
  } as const
  const read = useRead(
    shown ? () => readWarnings(api, connectionId, scope) : null,
    { ...options, reloads: reconnects },
  )
  const table = read.value?.table ?? null
  const groups = useMemo(
    () => table && warningGroups(filter(table)),
    [table, filter],
  )

  // Workload names are read when a row is first opened, so that users who only look at the summary
  // do not read the Pod list.
  const [wanted, setWanted] = useState(false)
  // When reselected, the rows that were open are closed.
  if (!shown && wanted) setWanted(false)
  // The namespaces to read are decided from the Warning table, so re-read every time a new table
  // arrives.
  const owners = useRead(
    shown && wanted && table
      ? () => readOwners(api, connectionId, table, scope, brief)
      : null,
    { ...options, reloads: read.readAt ?? 0 },
  )

  if (!offered) return null
  const openRelated: OpenRelated = (related) => {
    const target = resourceRefOf(kinds, related)
    const { uid } = related
    return (
      target &&
      (() =>
        openDetail(
          target,
          uid ? { uid, from: "Warnings by reason", listed: true } : undefined,
        ))
    )
  }
  return {
    label: "Warnings by reason",
    // Always selectable.
    disabled: null,
    refresh: read.refresh,
    groups,
    // The count before filtering by the search condition.
    total: table?.rows.length ?? 0,
    truncated: table?.truncated ?? false,
    // The namespaces that could not be read when narrowed to two or more namespaces.
    gaps: (read.value?.gaps ?? []).map((gap) => ({
      ...gap,
      reason: brief(gap.reason),
    })),
    readAt: read.readAt,
    error: brief(read.error),
    names: owners.value?.names ?? null,
    // Whether names are being read for the first time.
    namesLoading: owners.loading && !owners.value,
    namesNotes: owners.error
      ? [`Workload names are not shown: ${brief(owners.error)}`]
      : (owners.value?.notes ?? []),
    onDetail: () => setWanted(true),
    openRelated,
  }
}

export type WarningsSection = NonNullable<ReturnType<typeof useWarningsView>>

const readWarnings = (
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  scope: NamespaceScope,
) =>
  readObjectsScoped(api, connectionId, EVENT_KIND, scope, {
    fieldSelector: fieldSelector("type", "Warning"),
    // Also reads the deletion time from metadata, so that deleting= in search applies to this table
    // too.
    fields: [...EVENT_FIELDS, ...listFieldsOf(EVENT_KIND)],
  })

async function readOwners(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  warnings: ResourceTable,
  scope: NamespaceScope,
  brief: (reason: string) => string,
) {
  const namespaces = new Set(
    warningGroups(warnings)
      .flatMap(({ messages }) => messages.flatMap(({ objects }) => objects))
      .filter(isTraceablePod)
      .flatMap(({ namespace }) => namespace ?? []),
  )
  const done = (
    names: Map<string, string>,
    notes: string[],
    readAt: number,
  ) => {
    const outcome = { kind: "read" as const, readAt, names, notes }
    return outcome satisfies ReadOutcome<object>
  }
  if (namespaces.size === 0) return done(new Map(), [], Date.now())
  const read = (resource: ResourceKind, within: NamespaceScope) =>
    readObjectsScoped(api, connectionId, resource, within, {
      fields: OWNER_FIELDS,
    })
  const notes: string[] = []
  // Notices for cut-off lists and lists where some namespaces could not be read. effect is what
  // happens to the names because of it.
  const note = (
    { label }: ResourceKind,
    { table, cappedIn, gaps }: ScopedTable,
    effect: string,
  ) => {
    if (table.truncated)
      notes.push(
        `Only the first ${LIMIT} ${label} were read${cappedIn.length > 0 ? ` in ${cappedIn.join(", ")}` : ""}, so ${effect}.`,
      )
    if (gaps.length > 0)
      notes.push(
        `Could not read ${label} in ${gaps
          .map(({ namespace, reason }) => `${namespace} (${brief(reason)})`)
          .join(", ")}, so ${effect}.`,
      )
  }
  // If Pod Warnings are in only one namespace, read within it. If narrowed to two or more, read
  // only those with Warnings.
  const within =
    namespaces.size === 1
      ? [...namespaces]
      : scope.filter((namespace) => namespaces.has(namespace))
  const pods = await read(POD_KIND, within)
  if (pods.kind === "refused") return pods
  note(POD_KIND, pods, "some workload names are not shown")
  // Do not read the owners in namespaces whose Pods could not be read, because they are not used.
  const readable = within.filter(
    (name) => !pods.gaps.some(({ namespace }) => namespace === name),
  )
  const parents: ResourceTable[] = []
  for (const resource of [REPLICA_SET_KIND, JOB_KIND]) {
    if (!hasOwnerKind(pods.table, resource.kind)) continue
    const found = await read(resource, readable)
    if (found.kind === "refused") {
      notes.push(
        `Some workload names stop at their ${resource.kind}: ${brief(found.error)}`,
      )
      continue
    }
    parents.push(found.table)
    note(resource, found, `some workload names stop at their ${resource.kind}`)
  }
  return done(workloadNames(pods.table, parents), notes, pods.readAt)
}
