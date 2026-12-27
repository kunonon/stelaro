import type { AccessMemory } from "@/adapter/in/hooks/access-memory"
import { bulkDenials, newBatch } from "@/adapter/in/hooks/bulk-access"
import { objectReader, readListed } from "@/adapter/in/hooks/object-reader"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { ChangeQueue } from "@/adapter/in/hooks/useChangeQueue"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { DISRUPTION_BUDGET } from "@/domain/applied"
import {
  BULK_DELETE_FIELDS,
  BULK_RESTART_FIELDS,
  type BulkAction,
  type BulkItem,
  type BulkListed,
  bulkBlocker,
  bulkLabel,
  bulkQueue,
  deletionEffects,
  podDeletionNotes,
  restartProblem,
  uncheckedNotes,
} from "@/domain/bulk-change"
import { deletionOf } from "@/domain/deletion"
import {
  REMOVAL_BUDGET_FIELDS,
  REMOVAL_POD_FIELDS,
  REMOVAL_SERVICE_FIELDS,
} from "@/domain/pod-removal"
import type { Listed } from "@/domain/read-note"
import {
  isSameKind,
  kindKey,
  POD_KIND,
  type ResourceKind,
  SERVICE_KIND,
} from "@/domain/resource"
import { restartChange } from "@/domain/workload-change"
import { lockReason, type WriteAccess } from "@/domain/write-access"

export const QUEUE_BUSY =
  "Another set of changes is still running. Wait for it to finish, or stop it."

// Number of namespaces in which one kind is read. Beyond it, all namespaces are read at once.
const NAMESPACES = 5

export interface BulkChangeTool {
  // "Delete 12 pods"
  title: string
  question: string
  // All selected items per namespace. A null namespace means those without one.
  groups: {
    namespace: string | null
    items: { item: BulkItem; problem: string | null }[]
  }[]
  // The confirm button name, with the number that can be sent
  confirm: string
  notes: string[]
  checking: boolean
  readOnly: boolean
  blocked: string | null
  // Starts. If it cannot, does nothing and returns false.
  onStart: () => boolean
}

export interface BulkContext
  extends Pick<
    DetailContext,
    | "api"
    | "connectionId"
    | "kinds"
    | "kindList"
    | "refusals"
    | "reconnects"
    | "active"
    | "brief"
  > {
  connectionName: string
  access: WriteAccess
  ownAccess: AccessMemory
  queue: ChangeQueue
}

// Reads once per kind the list of each namespace that has selections. With many namespaces, reads
// the whole at once.
// If only some could be read, the unread namespaces and reasons are kept in gaps.
async function readFor(
  items: readonly BulkItem[],
  read: (namespace: string | undefined) => Promise<Listed>,
): Promise<BulkListed> {
  const names = [...new Set(items.map(({ namespace }) => namespace))]
  const scopes =
    names.length > NAMESPACES || names.includes(null)
      ? [undefined]
      : names.map((name) => name ?? undefined)
  const results = await settleLimited(scopes.map((name) => () => read(name)))
  const lists = results.map(
    (result): Listed =>
      result.status === "fulfilled"
        ? result.value
        : { items: null, error: String(result.reason), truncated: false },
  )
  const found = lists.flatMap((list) => (list.items ? [list.items] : []))
  return {
    items: found.length > 0 ? found.flat() : null,
    error:
      found.length > 0
        ? ""
        : (lists.find(({ error }) => error !== "")?.error ?? ""),
    truncated: lists.some(({ truncated }) => truncated),
    gaps:
      found.length > 0
        ? lists.flatMap(({ items, error }, at) =>
            items === null
              ? [{ namespace: scopes[at] ?? "", reason: error }]
              : [],
          )
        : [],
  }
}

// The tool pane for deleting or restarting selected resources together. Once on open, reads lists
// per kind and namespace to examine the impact, and on confirm hands them to the tab's sequential
// change.
export function useBulkChange(
  context: BulkContext,
  action: BulkAction,
  items: readonly BulkItem[],
): BulkChangeTool {
  const { api, connectionId, connectionName, access, active, brief, queue } =
    context
  const reader = objectReader(context)
  const read = useRead(
    async () => {
      const listed = async (list: Promise<BulkListed>) => {
        const found = await list
        return {
          ...found,
          error: found.error && brief(found.error),
          gaps: found.gaps.map(({ namespace, reason }) => ({
            namespace,
            reason: brief(reason),
          })),
        }
      }
      const pods = items.filter(({ kind }) => isSameKind(kind, POD_KIND))
      const kinds = new Map<string, { kind: ResourceKind; items: BulkItem[] }>()
      // Kinds that cannot be changed in bulk are not read
      for (const item of items) {
        if (bulkBlocker(action, item) !== null) continue
        const key = kindKey(item.kind)
        const same = kinds.get(key)
        if (same) same.items.push(item)
        else kinds.set(key, { kind: item.kind, items: [item] })
      }
      const fields =
        action === "restart" ? BULK_RESTART_FIELDS : BULK_DELETE_FIELDS
      const [lists, services, budgets, denied] = await Promise.all([
        settleLimited(
          [...kinds].map(([key, { kind, items }]) => async () => {
            const list = await listed(
              readFor(items, (namespace) =>
                reader.many(kind, {
                  namespace,
                  fields: isSameKind(kind, POD_KIND)
                    ? REMOVAL_POD_FIELDS
                    : fields,
                }),
              ),
            )
            return [key, list] as const
          }),
        ),
        pods.length > 0
          ? listed(
              readFor(pods, (namespace) =>
                reader.many(SERVICE_KIND, {
                  namespace,
                  fields: REMOVAL_SERVICE_FIELDS,
                }),
              ),
            )
          : null,
        pods.length > 0
          ? listed(
              readFor(pods, (namespace) =>
                readListed(context, reader, DISRUPTION_BUDGET, {
                  namespace,
                  fields: REMOVAL_BUDGET_FIELDS,
                }),
              ),
            )
          : null,
        bulkDenials(context, context.ownAccess, items, {
          verb: action === "delete" ? "delete" : "patch",
        }),
      ])
      return {
        kind: "read" as const,
        readAt: Date.now(),
        lists: new Map(
          lists.flatMap((result) =>
            result.status === "fulfilled" ? [result.value] : [],
          ),
        ),
        services,
        budgets,
        denied,
      }
    },
    { key: connectionId, every: "open", active },
  )
  const { value } = read

  const problemOf = (item: BulkItem): string | null => {
    const list = value?.lists.get(kindKey(item.kind))
    return (
      lockReason(access, item.namespace) ??
      bulkBlocker(action, item) ??
      value?.denied(item) ??
      (action === "restart" && list ? restartProblem(item, list) : null)
    )
  }
  const checked = items.map((item) => ({ item, problem: problemOf(item) }))
  const ready = checked.filter(({ problem }) => problem === null)
  const names = [...new Set(items.map(({ namespace }) => namespace))].sort(
    (a, b) => (a ?? "").localeCompare(b ?? ""),
  )
  const going = ready.map(({ item }) => item)
  const pods = going.filter(({ kind }) => isSameKind(kind, POD_KIND))
  const podList = value?.lists.get(kindKey(POD_KIND))
  const label = bulkLabel(action, items)
  // The counts in the question and confirm button include only what can be sent
  const sent = bulkLabel(action, going.length > 0 ? going : items)
  // For restart, what cannot be sent is unknown until the current state is read
  const waiting = action === "restart" && value === null
  const blocked =
    queue.remaining > 0
      ? QUEUE_BUSY
      : waiting
        ? "Checking the current state"
        : going.length === 0
          ? `None of these can be ${action === "delete" ? "deleted" : "restarted"} here.`
          : null
  return {
    title: label,
    question: `${sent} on ${connectionName}?`,
    groups: names.map((namespace) => ({
      namespace,
      items: checked.filter(({ item }) => item.namespace === namespace),
    })),
    confirm: sent,
    notes: [
      ...(value === null || going.length === 0
        ? []
        : action === "restart"
          ? [
              "Pods are replaced by the update strategy of each workload. One restart does not wait for the one before it.",
              ...[...value.lists].flatMap(([key, list]) => {
                const same = going.filter(({ kind }) => kindKey(kind) === key)
                return same.length > 0
                  ? uncheckedNotes(
                      `the current state of ${same[0].kind.label}`,
                      same,
                      list,
                    )
                  : []
              }),
            ]
          : [
              ...(podList && value.services && value.budgets && pods.length > 0
                ? podDeletionNotes(pods, {
                    pods: podList,
                    services: value.services,
                    budgets: value.budgets,
                  })
                : []),
              ...deletionEffects(going, value.lists),
            ]),
      "They are sent one at a time, and a failure does not stop the rest.",
    ],
    checking: value === null,
    readOnly: access.kind === "readOnly",
    blocked,
    onStart: () => {
      if (blocked !== null) return false
      return queue.start(
        bulkQueue(items, {
          batch: newBatch(label),
          done: action === "delete" ? "Deleted" : "Restarted",
          problemOf,
          send: (item, batch) =>
            action === "delete"
              ? api.deleteObject(connectionId, item, deletionOf(batch))
              : api.changeObject(connectionId, item, {
                  ...restartChange(new Date().toISOString()),
                  batch,
                }),
        }),
        // Each is independent, so continue even if some are rejected
        { stopOnFailure: false, label },
      )
    },
  }
}
