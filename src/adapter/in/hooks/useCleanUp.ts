import { useMemo, useState } from "react"
import { bulkDenials, newBatch } from "@/adapter/in/hooks/bulk-access"
import { heldRefusals } from "@/adapter/in/hooks/held-refusals"
import { readObjectsScoped } from "@/adapter/in/hooks/read-scoped"
import { type BulkContext, QUEUE_BUSY } from "@/adapter/in/hooks/useBulkChange"
import { useRead } from "@/adapter/in/hooks/useRead"
import { type BulkItem, bulkQueue } from "@/domain/bulk-change"
import { deletionOf } from "@/domain/deletion"
import {
  FINISHED_JOB_FIELDS,
  FINISHED_POD_FIELDS,
  FINISHED_PODS,
  type FinishedGroup,
  finishedGroups,
  hasJobPods,
} from "@/domain/finished-pods"
import type { NamespaceScope } from "@/domain/namespace-scope"
import { plural } from "@/domain/plural"
import { cappedNote, unreadNote } from "@/domain/read-note"
import { POD_KIND } from "@/domain/resource"
import { JOB_KIND } from "@/domain/workload-events"
import { lockReason } from "@/domain/write-access"

export interface CleanUp {
  question: string
  scope: string
  // Whether several namespaces are read. Adds namespace to row names.
  manyNamespaces: boolean
  // null until read
  groups: FinishedGroup[] | null
  chosen: ReadonlySet<string>
  onToggle: (key: string) => void
  // Number of Pods to send. Excludes those selected but unsendable.
  count: number
  // Counts of unsent Pods per reason
  problems: string[]
  notes: string[]
  // Unread ranges. Shown even when there are no items.
  gaps: string[]
  error: string
  loading: boolean
  readOnly: boolean
  blocked: string | null
  onReadAgain: () => void
  // Starts. If it cannot, does nothing and returns false.
  onStart: () => boolean
}

// The tool pane for cleaning up finished Pods together. On open and on Read again, reads once the
// finished Pods in the list's scope, and Jobs too if there are Job Pods.
export function useCleanUp(
  context: BulkContext,
  scope: NamespaceScope,
): CleanUp {
  const { api, connectionId, connectionName, access, active, brief, queue } =
    context
  const read = useRead(
    async () => {
      const found = await readObjectsScoped(
        api,
        connectionId,
        POD_KIND,
        scope,
        { fieldSelector: FINISHED_PODS, fields: FINISHED_POD_FIELDS },
      )
      if (found.kind === "refused") return found
      const pods = found.table.rows.map(({ object }) => object)
      const send = heldRefusals(context.refusals, context.reconnects)
      const jobs = hasJobPods(pods)
        ? await send(`list jobs for clean up ${scope.join(",")}`, () =>
            readObjectsScoped(api, connectionId, JOB_KIND, scope, {
              fields: FINISHED_JOB_FIELDS,
            }),
          )
        : null
      const groups = finishedGroups(
        pods,
        jobs === null
          ? { items: [], error: "", truncated: false }
          : jobs.kind === "refused"
            ? { items: null, error: jobs.error, truncated: false }
            : {
                items: jobs.table.rows.map(({ object }) => object),
                error: "",
                // Do not regard Jobs of unreadable namespaces as gone
                truncated: jobs.table.truncated || jobs.gaps.length > 0,
              },
        Date.now(),
      )
      const denied = await bulkDenials(
        context,
        context.ownAccess,
        groups.flatMap(({ items }) => items),
        { verb: "delete" },
      )
      return {
        kind: "read" as const,
        readAt: found.readAt,
        groups,
        denied,
        gaps: [
          ...(found.table.truncated ? [cappedNote("finished pods")] : []),
          ...found.gaps.map(({ namespace, reason }) =>
            unreadNote(`the pods in ${namespace}`, brief(reason)),
          ),
          ...(jobs?.kind === "refused"
            ? [unreadNote("the jobs", brief(jobs.error))]
            : []),
          ...(jobs?.kind === "read"
            ? [
                ...(jobs.table.truncated
                  ? ["Could not check all jobs: there are too many to read."]
                  : []),
                ...jobs.gaps.map(({ namespace, reason }) =>
                  unreadNote(`the jobs in ${namespace}`, brief(reason)),
                ),
              ]
            : []),
        ],
      }
    },
    { key: connectionId, every: "open", active },
  )
  // While re-reading, do not let previously read items be selected
  const value = read.loading || read.error ? null : read.value
  // What was changed from the initial selection
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set())
  const chosen = useMemo(
    () =>
      new Set(
        (value?.groups ?? [])
          .filter(({ key, held }) => (held === null) !== toggled.has(key))
          .map(({ key }) => key),
      ),
    [value, toggled],
  )
  const items = (value?.groups ?? [])
    .filter(({ key }) => chosen.has(key))
    .flatMap(({ items }) => items)
  const problemOf = (item: BulkItem) =>
    lockReason(access, item.namespace) ?? value?.denied(item) ?? null
  const problems = new Map<string, number>()
  for (const item of items) {
    const problem = problemOf(item)
    if (problem) problems.set(problem, (problems.get(problem) ?? 0) + 1)
  }
  const refused = [...problems.values()].reduce((sum, count) => sum + count, 0)
  const count = items.length - refused
  // The heading of the progress row and Operation Log. Unsendable ones are listed too, with
  // reasons.
  const label = `Clean up ${plural(items.length, "finished pod")}`
  const blocked =
    queue.remaining > 0
      ? QUEUE_BUSY
      : value === null
        ? read.error
          ? "The finished pods could not be read"
          : "Reading the finished pods"
        : items.length === 0
          ? "Select pods first"
          : count === 0
            ? "None of these can be deleted here."
            : null
  return {
    question: `Clean up ${plural(count, "finished pod")} on ${connectionName}?`,
    scope:
      scope.length === 0
        ? "All namespaces"
        : scope.length === 1
          ? `Namespace ${scope[0]}`
          : `Namespaces ${scope.join(", ")}`,
    manyNamespaces: scope.length !== 1,
    groups: value?.groups ?? null,
    chosen,
    onToggle: (key) =>
      setToggled((current) => {
        const next = new Set(current)
        if (!next.delete(key)) next.add(key)
        return next
      }),
    count,
    problems: [...problems].map(
      ([problem, count]) =>
        `${plural(count, "pod")} will not be sent. ${problem}`,
    ),
    notes: ["Their logs and exit details can no longer be read after that."],
    gaps: value?.gaps ?? [],
    error: read.error && `Could not read the pods: ${brief(read.error)}`,
    loading: read.loading,
    readOnly: access.kind === "readOnly",
    blocked,
    onReadAgain: () => {
      setToggled(new Set())
      // Asked to, so resend those rejected for lack of permission and ask about your own
      // permissions again
      context.refusals.clear()
      context.ownAccess.clear()
      read.refresh()
    },
    onStart: () => {
      if (blocked !== null) return false
      return queue.start(
        bulkQueue(items, {
          batch: newBatch(label),
          done: "Deleted",
          problemOf,
          send: (item, batch) =>
            api.deleteObject(connectionId, item, deletionOf(batch)),
        }),
        { stopOnFailure: false, label },
      )
    },
  }
}
