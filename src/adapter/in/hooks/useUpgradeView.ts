import { useMemo } from "react"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import type { NodePodRow } from "@/adapter/in/hooks/useDrainWork"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { useRead } from "@/adapter/in/hooks/useRead"
import { DISRUPTION_BUDGET } from "@/domain/applied"
import { EVICTION_BUDGET_FIELDS } from "@/domain/eviction"
import { record, text } from "@/domain/json"
import { NODE_POD_FIELDS, onNode } from "@/domain/node-pods"
import {
  leftFacts,
  splitPods,
  UPGRADE_NODE_FIELDS,
  type UpgradeNode,
  upgradeNode,
  versionGroups,
} from "@/domain/node-upgrade"
import { cappedNote, type Listed, unreadNote } from "@/domain/read-note"
import {
  isSameKind,
  NODE_KIND,
  POD_KIND,
  type ResourceTable,
} from "@/domain/resource"
import { listFieldsOf } from "@/domain/row-fields"
import { shortVersion } from "@/domain/server-version"
import type { ReadOutcome } from "@/port/cluster-api"

// If the number of cordoned Nodes is up to this, read Pods per Node. If more, read all Pods at once
// and split them.
const PER_NODE_READS = 5

// Also reads the list row fields, so that it can be filtered with the same search conditions as the
// list.
const NODE_FIELDS = [
  ...new Set([...listFieldsOf(NODE_KIND), ...UPGRADE_NODE_FIELDS]),
]

export interface CordonedNode extends UpgradeNode {
  // The remaining Pods. null if unreadable or only partly read.
  left: NodePodRow[] | null
  daemons: number
}

// The "Upgrade" view of the Node list. The number of Nodes per version, and the Pods remaining on
// cordoned Nodes. While shown, reads every 60 seconds.
export function useUpgradeView({
  api,
  connectionId,
  kind,
  kinds,
  kindList,
  filter,
  live,
  reconnects,
  isShown,
  openDetail,
  version = null,
  brief,
}: ListViewContext) {
  const offered = isSameKind(kind, NODE_KIND)
  const wanted = offered && isShown("upgrade")
  const options = { every: "60s", active: live, reloads: reconnects } as const
  const nodes = useRead(
    wanted
      ? () => api.readObjects(connectionId, NODE_KIND, { fields: NODE_FIELDS })
      : null,
    { key: connectionId, ...options },
  )
  const nodeTable = nodes.value?.table ?? null
  const cordoned = useMemo(
    () =>
      (nodeTable?.rows ?? [])
        .map(({ object }) => upgradeNode(object))
        .filter(({ cordoned }) => cordoned)
        .map(({ name }) => name)
        .sort(),
    [nodeTable],
  )
  const key = JSON.stringify([connectionId, cordoned])
  const pods = useRead(
    wanted && cordoned.length > 0
      ? async (): Promise<ReadOutcome<{ tables: ResourceTable[] }>> => {
          const selectors =
            cordoned.length > PER_NODE_READS
              ? [undefined]
              : cordoned.map(onNode)
          const outcomes = await Promise.all(
            selectors.map((fieldSelector) =>
              api.readObjects(connectionId, POD_KIND, {
                fieldSelector,
                fields: NODE_POD_FIELDS,
              }),
            ),
          )
          const tables: ResourceTable[] = []
          for (const outcome of outcomes) {
            // If even one is rejected, do not make it look like there are no others.
            if (outcome.kind === "refused") return outcome
            tables.push(outcome.table)
          }
          return { kind: "read", readAt: Date.now(), tables }
        }
      : null,
    { key, ...options },
  )
  const budgetList = listedKind(kinds, kindList, DISRUPTION_BUDGET)
  const budgetKind = budgetList.kind
  // Treat PodDisruptionBudget as nonexistent only when it is confirmed that the kind does not
  // exist.
  const kindError =
    budgetKind || budgetList.absent
      ? ""
      : budgetList.waiting
        ? "the list of kinds is not read yet"
        : budgetList.error
  const budgets = useRead(
    wanted && cordoned.length > 0 && budgetKind
      ? () =>
          api.readObjects(connectionId, budgetKind, {
            fields: EVICTION_BUDGET_FIELDS,
          })
      : null,
    { key, ...options },
  )
  const budgetsError = cordoned.length > 0 ? kindError || budgets.error : ""
  const listed = useMemo((): Listed => {
    const table = budgetsError ? null : (budgets.value?.table ?? null)
    return {
      items: table?.rows.map(({ object }) => object) ?? null,
      error: budgetsError,
      truncated: table?.truncated ?? false,
    }
  }, [budgets.value, budgetsError])
  // When it can no longer be read, do not show old numbers as current ones.
  const tables = pods.error ? null : (pods.value?.tables ?? null)
  const truncated = tables?.some((table) => table.truncated) ?? false
  const podsReadAt = pods.readAt ?? 0
  const shown = useMemo(() => {
    if (!nodeTable) return null
    const all = filter(nodeTable).rows.map(({ object }) => upgradeNode(object))
    const rows = tables?.flatMap((table) => table.rows) ?? null
    return {
      groups: versionGroups(all, version),
      cordoned: all
        .filter(({ cordoned }) => cordoned)
        .map((node): CordonedNode => {
          if (!rows || truncated) return { ...node, left: null, daemons: 0 }
          const { left, daemons } = splitPods(
            rows.filter(
              ({ object }) =>
                text(record(record(object).spec).nodeName) === node.name,
            ),
            ({ object }) => object,
          )
          return {
            ...node,
            daemons,
            left: left.map((row) => ({
              row,
              facts: leftFacts(row.object, listed, podsReadAt),
            })),
          }
        }),
    }
  }, [nodeTable, filter, version, tables, truncated, listed, podsReadAt])
  if (!offered) return null
  const times = [
    nodes.readAt,
    ...(cordoned.length > 0 ? [pods.readAt] : []),
  ].flatMap((time) => time ?? [])
  return {
    label: "Upgrade",
    groups: shown?.groups ?? null,
    cordoned: shown?.cordoned ?? [],
    // The number of replicas before filtering by search.
    total: nodeTable?.rows.length ?? 0,
    // The table used to look up Pod columns (Status and so on).
    podTable: tables?.[0] ?? null,
    server: version && shortVersion(version),
    error: brief(nodes.error),
    // The reason the remaining count cannot be shown. Empty while still reading.
    podsNote: pods.error
      ? unreadNote("pods", brief(pods.error))
      : truncated
        ? cappedNote("pods")
        : "",
    notes: [
      ...(nodeTable?.truncated ? [cappedNote("nodes")] : []),
      ...(budgetsError
        ? [unreadNote("PodDisruptionBudgets", brief(budgetsError))]
        : listed.truncated
          ? [cappedNote("PodDisruptionBudgets")]
          : []),
    ],
    readAt: times.length > 0 ? Math.min(...times) : null,
    refresh: () => {
      nodes.refresh()
      pods.refresh()
      budgets.refresh()
    },
    openNode: (name: string) =>
      openDetail({ kind: NODE_KIND, namespace: null, name }),
    openPod: ({
      namespace,
      name,
    }: {
      namespace: string | null
      name: string
    }) => openDetail({ kind: POD_KIND, namespace, name }),
  }
}

export type UpgradeViewValue = NonNullable<ReturnType<typeof useUpgradeView>>
