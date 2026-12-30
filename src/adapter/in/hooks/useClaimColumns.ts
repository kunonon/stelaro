import { useMemo } from "react"
import { readObjectsScoped } from "@/adapter/in/hooks/read-scoped"
import type { ListColumnContext } from "@/adapter/in/hooks/useListColumns"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  CLAIM_POD_FIELDS,
  CLAIM_WORKLOAD_FIELDS,
  claimUsers,
} from "@/domain/claim-users"
import { shownColumns } from "@/domain/columns"
import { scopeKey } from "@/domain/namespace-scope"
import { cappedNote, unreadNote } from "@/domain/read-note"
import {
  isSameKind,
  PERSISTENT_VOLUME_CLAIM_KIND,
  POD_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
} from "@/domain/resource"

export const USED_BY = "Used by"

const kindNamed = (name: string) =>
  RESOURCE_KINDS.find(({ kind }) => kind === name) as ResourceKind
const DEPLOYMENT_KIND = kindNamed("Deployment")
const STATEFUL_SET_KIND = kindNamed("StatefulSet")
const DAEMON_SET_KIND = kindNamed("DaemonSet")
const CRON_JOB_KIND = kindNamed("CronJob")
const JOB_KIND = kindNamed("Job")

// The Used by column of the PVC list. Only while shown, reads every 60 seconds the Pods in the
// list's scope and the 5 kinds that can reference without Pods.
// ponytail: ownerless ReplicaSets and ReplicationControllers at 0 replicas are not looked at. Add
// the kinds if needed.
export function useClaimColumns({
  api,
  connectionId,
  kind,
  table,
  scope,
  saved,
  live,
  reloads,
  now,
  brief,
}: ListColumnContext) {
  const isClaim = isSameKind(kind, PERSISTENT_VOLUME_CLAIM_KIND)
  const shown =
    isClaim &&
    table !== null &&
    shownColumns(table, [USED_BY], saved).includes(USED_BY)
  const options = {
    key: `${connectionId}/${scopeKey(scope)}`,
    every: "60s",
    active: live,
    reloads,
  } as const
  const listing = (kind: ResourceKind, fields: readonly string[]) =>
    shown
      ? () => readObjectsScoped(api, connectionId, kind, scope, { fields })
      : null
  const pods = useRead(listing(POD_KIND, CLAIM_POD_FIELDS), options)
  const deployments = useRead(
    listing(DEPLOYMENT_KIND, CLAIM_WORKLOAD_FIELDS),
    options,
  )
  const statefulSets = useRead(
    listing(STATEFUL_SET_KIND, CLAIM_WORKLOAD_FIELDS),
    options,
  )
  const daemonSets = useRead(
    listing(DAEMON_SET_KIND, CLAIM_WORKLOAD_FIELDS),
    options,
  )
  const jobs = useRead(listing(JOB_KIND, CLAIM_WORKLOAD_FIELDS), options)
  const cronJobs = useRead(
    listing(CRON_JOB_KIND, CLAIM_WORKLOAD_FIELDS),
    options,
  )
  // Once unreadable, do not present old values as current
  const tableOf = (read: typeof pods) =>
    read.error ? null : (read.value?.table ?? null)
  const podTable = tableOf(pods)
  const deploymentTable = tableOf(deployments)
  const statefulSetTable = tableOf(statefulSets)
  const daemonSetTable = tableOf(daemonSets)
  const cronJobTable = tableOf(cronJobs)
  const jobTable = tableOf(jobs)
  const usersOf = useMemo(
    () =>
      podTable &&
      claimUsers(podTable.rows, [
        ...(deploymentTable?.rows ?? []),
        ...(statefulSetTable?.rows ?? []),
        ...(daemonSetTable?.rows ?? []),
        ...(cronJobTable?.rows ?? []),
        ...(jobTable?.rows ?? []),
      ]),
    [
      podTable,
      deploymentTable,
      statefulSetTable,
      daemonSetTable,
      cronJobTable,
      jobTable,
    ],
  )
  if (!isClaim) return null

  const reads = [
    { what: "pods", read: pods, effect: "" },
    ...[
      { what: "Deployments", read: deployments },
      { what: "StatefulSets", read: statefulSets },
      { what: "DaemonSets", read: daemonSets },
      { what: "CronJobs", read: cronJobs },
      { what: "Jobs", read: jobs },
    ].map((entry) => ({
      ...entry,
      effect: ". Workloads that may use a claim again are not all named",
    })),
  ]
  const podGaps = pods.value?.gaps ?? []
  return {
    now,
    // null until Pods can be read
    usersOf,
    reading: shown && pods.value === null && !pods.error,
    // Whether not all Pods of that namespace could be read
    isPartial: (namespace: string | null) =>
      podTable?.truncated === true ||
      podGaps.some((gap) => gap.namespace === namespace),
    usageNote: null,
    columns: [USED_BY],
    notes: shown
      ? reads.flatMap(({ what, read, effect }) => {
          if (read.error)
            return [`${unreadNote(what, brief(read.error))}${effect}`]
          const gaps = read.value?.gaps ?? []
          return [
            ...(read.value?.table.truncated ? [cappedNote(what)] : []),
            ...(gaps.length > 0
              ? [
                  `${unreadNote(
                    what,
                    gaps
                      .map(
                        ({ namespace, reason }) =>
                          `${namespace} (${brief(reason)})`,
                      )
                      .join(", "),
                  )}${effect}`,
                ]
              : []),
          ]
        })
      : [],
    refresh: () => {
      for (const { read } of reads) read.refresh()
    },
  }
}

export type ClaimColumns = NonNullable<ReturnType<typeof useClaimColumns>>
