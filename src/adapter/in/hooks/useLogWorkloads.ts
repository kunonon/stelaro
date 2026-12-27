import { useMemo, useState } from "react"
import { heldKey, heldRefusals } from "@/adapter/in/hooks/held-refusals"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { errorMessage } from "@/domain/error-text"
import {
  LOG_WORKLOAD_FIELDS,
  LOG_WORKLOAD_KINDS,
  type LogPod,
  type LogWorkload,
  logPods,
  logWorkloadOf,
  MAX_ADDED_WORKLOADS,
} from "@/domain/log-sources"
import { POD_KIND } from "@/domain/resource"
import { POD_TABLE_FIELDS } from "@/domain/row-fields"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

// Pods under an added workload.
export interface AddedPods {
  // null if not read yet.
  pods: LogPod[] | null
  truncated: boolean
  // Reason it could not be read. Pods read before are kept.
  error: string
}

const UNREAD: AddedPods = { pods: null, truncated: false, error: "" }

const NO_WORKLOADS = { added: [], found: new Map<string, AddedPods>() }

type Refused = Extract<ReadOutcome<unknown>, { kind: "refused" }>

const refuse = (cause: unknown): Refused => ({
  kind: "refused",
  code: null,
  error: errorMessage(cause),
  retryable: false,
})

// Other workloads followed together in Logs. While Logs or the chooser screen is shown (following),
// reads their Pods one workload at a time every 30 seconds. If one cannot be read, the others
// continue. Those without permission (403) are not resent until Refresh or a reconnect.
export function useLogWorkloads(
  {
    api,
    connectionId,
    reconnects,
    refusals,
  }: Pick<DetailContext, "api" | "connectionId" | "reconnects" | "refusals">,
  following: boolean,
  // Workloads followed from the start, and their Pods that have been read.
  initial: {
    added: readonly LogWorkload[]
    found: ReadonlyMap<string, AddedPods>
  } = NO_WORKLOADS,
) {
  const [added, setAdded] = useState(initial.added)
  const [found, setFound] = useState(initial.found)
  const podsOf = ({ key }: LogWorkload) => `log pods ${key}`
  const readPods = (workload: LogWorkload) =>
    heldRefusals(refusals, reconnects)(podsOf(workload), () =>
      api.readObjects(connectionId, POD_KIND, {
        namespace: workload.namespace,
        labelSelector: workload.selector,
        fields: POD_TABLE_FIELDS,
      }),
    )
  const { refresh } = useRead(
    added.length > 0 && following
      ? async () => {
          await Promise.all(
            added.map(async (workload) => {
              const outcome = await readPods(workload)
              setFound((before) =>
                new Map(before).set(
                  workload.key,
                  outcome.kind === "read"
                    ? {
                        pods: logPods(outcome.table),
                        truncated: outcome.table.truncated,
                        error: "",
                      }
                    : {
                        ...(before.get(workload.key) ?? UNREAD),
                        error: outcome.error,
                      },
                ),
              )
            }),
          )
          return { kind: "read", readAt: Date.now() }
        }
      : null,
    {
      key: `${connectionId}/${added.map(({ key }) => key).join()}`,
      every: "30s",
      active: following,
      reloads: reconnects,
    },
  )
  return {
    added,
    // Pods under each workload, by workload key. Those not read yet are not included.
    found,
    add: (workload: LogWorkload) =>
      setAdded((before) =>
        before.length >= MAX_ADDED_WORKLOADS ||
        before.some(({ key }) => key === workload.key)
          ? before
          : [...before, workload],
      ),
    remove: (key: string) => {
      setAdded((before) => before.filter((workload) => workload.key !== key))
      setFound((before) => {
        const rest = new Map(before)
        rest.delete(key)
        return rest
      })
    },
    chooseContainer: (key: string, container: string | null) =>
      setAdded((before) =>
        before.map((workload) =>
          workload.key === key ? { ...workload, container } : workload,
        ),
      ),
    refresh: () => {
      for (const workload of added)
        refusals.delete(heldKey(reconnects, podsOf(workload)))
      refresh()
    },
  }
}

export type LogWorkloads = ReturnType<typeof useLogWorkloads>

export interface WorkloadChoices {
  workloads: LogWorkload[]
  // Reasons some kinds could not be read.
  failures: string[]
  // Notices that lists were cut off at the limit.
  limits: string[]
}

// Workloads selectable in Add workloads. Read once when the screen is opened (open) and when the
// namespace is changed.
export function useWorkloadChoices(
  api: Pick<ClusterApi, "readObjects" | "listNamespaces">,
  connectionId: string,
  namespace: string,
  open: boolean,
  brief: (reason: string) => string,
) {
  const namespaces = useRead(
    open
      ? async () => {
          const list = await api.listNamespaces(connectionId)
          return list.kind === "listed"
            ? ({ kind: "read", readAt: Date.now(), names: list.names } as const)
            : ({ ...list, kind: "refused", code: null } as const)
        }
      : null,
    { key: connectionId, every: "open" },
  )
  const choices = useRead<{ value: WorkloadChoices }>(
    open && namespace !== ""
      ? async () => {
          const results = await Promise.all(
            LOG_WORKLOAD_KINDS.map(async (kind) => ({
              kind,
              outcome: await api
                .readObjects(connectionId, kind, {
                  namespace,
                  fields: LOG_WORKLOAD_FIELDS,
                })
                .catch(refuse),
            })),
          )
          const failed = results.flatMap(({ kind, outcome }) =>
            outcome.kind === "refused"
              ? [`${kind.kind}s could not be read: ${brief(outcome.error)}`]
              : [],
          )
          return {
            kind: "read",
            readAt: Date.now(),
            value: {
              workloads: results.flatMap(({ kind, outcome }) =>
                outcome.kind === "read"
                  ? outcome.table.rows.flatMap(
                      (row) => logWorkloadOf(kind, row) ?? [],
                    )
                  : [],
              ),
              failures: failed,
              limits: results.flatMap(({ kind, outcome }) =>
                outcome.kind === "read" && outcome.table.truncated
                  ? [
                      `Only the first ${outcome.table.rows.length.toLocaleString("en-US")} ${kind.kind}s are listed.`,
                    ]
                  : [],
              ),
            },
          }
        }
      : null,
    { key: `${connectionId}/${namespace}`, every: "open" },
  )
  return useMemo(
    () => ({
      // If they cannot be read, the user types the name.
      namespaces: namespaces.value?.names ?? null,
      namespacesError: namespaces.error,
      choices: choices.value?.value ?? null,
      loading: choices.loading,
    }),
    [namespaces.value, namespaces.error, choices.value, choices.loading],
  )
}
