import { useMemo } from "react"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import {
  type EventsRead,
  LOSS_EVENT_FIELDS,
  LOSS_REASONS,
  type NewestPod,
  newestPodOf,
} from "@/domain/newest-pod"
import { uidOf } from "@/domain/overview"
import { EVENT_KIND } from "@/domain/resource"
import { fieldSelector } from "@/domain/search-query"
import type { ReadOutcome } from "@/port/cluster-api"

type Events = Omit<Extract<EventsRead, { state: "read" }>, "state">

// Why the newest Pod under it was created. null until the list of revisions can be read, and for
// workloads without Pods. Reads the remaining events with 4 requests only when the object,
// revisions and Pods alone do not decide it. Only once for the same Pod.
export function useNewestPod(
  {
    api,
    connectionId,
    target: { namespace },
    object,
    live,
    lost,
    reconnects,
    isOpen,
    brief,
  }: DetailContext,
  workload: WorkloadSections | null,
): (NewestPod & { refresh: () => void }) | null {
  const history = workload?.history
  const members = history?.members ?? null
  const owned = history?.owned
  const error = history?.error ?? ""
  // While waiting for the list of revisions, does not write that it cannot be determined.
  const ready = history?.read === true || error !== ""
  // For something deleted or recreated, does not make a verdict from a stopped read.
  const judge = (events: EventsRead) =>
    !lost && members && owned && ready && isOpen("details", true)
      ? newestPodOf(object, members, { owned, error }, events, Date.now())
      : null
  // biome-ignore lint/correctness/useExhaustiveDependencies: judge is determined only by the values below
  const first = useMemo(
    () => judge({ state: "loading" }),
    [object, members, owned, error, ready, isOpen, lost],
  )
  const uid = uidOf(object)
  const events = useRead<Events>(
    first?.wantsEvents && namespace
      ? async () => {
          const selectors = [
            fieldSelector("involvedObject.uid", uid),
            ...LOSS_REASONS.map((reason) => `reason=${reason}`),
          ]
          const results = await settleLimited(
            selectors.map(
              (fieldSelector) => () =>
                api.readObjects(connectionId, EVENT_KIND, {
                  namespace,
                  fieldSelector,
                  fields: LOSS_EVENT_FIELDS,
                }),
            ),
          )
          const tables: Extract<
            Awaited<ReturnType<typeof api.readObjects>>,
            { kind: "read" }
          >[] = []
          for (const result of results) {
            if (result.status === "rejected")
              return Promise.reject(result.reason)
            // If even one cannot be read, the rest alone cannot say there are none.
            if (result.value.kind === "refused") return result.value
            tables.push(result.value)
          }
          const objects = tables.map(({ table }) =>
            table.rows.map(({ object }) => object),
          )
          return {
            kind: "read",
            readAt: tables[0].readAt,
            own: objects[0],
            losses: objects.slice(1).flat(),
            partial: tables.some(({ table }) => table.truncated),
          } satisfies ReadOutcome<Events>
        }
      : null,
    {
      key: JSON.stringify([connectionId, uid, first?.pod?.uid]),
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  const { value, error: eventsError } = events
  // biome-ignore lint/correctness/useExhaustiveDependencies: judge is determined only by the same values as above
  const answer = useMemo(
    () =>
      !first?.wantsEvents
        ? first
        : judge(
            value
              ? { ...value, state: "read" }
              : eventsError
                ? { state: "error", error: brief(eventsError) }
                : { state: "loading" },
          ),
    [first, value, eventsError],
  )
  return answer && { ...answer, refresh: events.refresh }
}
