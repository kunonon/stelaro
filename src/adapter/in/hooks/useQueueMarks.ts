import { useMemo } from "react"
import type { MapRowMarks } from "@/adapter/in/components/map/map-result"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { MapObject } from "@/domain/cluster-map"
import { record } from "@/domain/json"
import {
  KUEUE_WORKLOAD_FIELDS,
  kueueKind,
  kueueWorkloadOf,
} from "@/domain/kueue"
import type { ResourceKind } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// The "queued in team-a" mark added to Job rows on the map. Reads Workloads every 60 seconds only
// while Kueue is installed, there are suspended Jobs (held waiting by Kueue) in the scope and the
// map is shown. Nothing is shown if unreadable. On the map's Refresh, refresh is also called to
// re-read.
export function useQueueMarks(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  {
    active,
    scope,
    kinds,
    workloads,
    reconnects,
  }: {
    active: boolean
    scope: string | null
    kinds: readonly ResourceKind[]
    // Workloads the map read. None until loaded.
    workloads: readonly MapObject[] | undefined
    reconnects: number
  },
): { marks: MapRowMarks | undefined; refresh: () => void } {
  const kind = kueueKind(kinds, "Workload")
  // uids of suspended Jobs. Keys of Job rows on the map are uids.
  const suspended = useMemo(
    () =>
      new Set(
        (workloads ?? []).flatMap(({ kind, metadata, spec }) =>
          kind === "Job" && record(spec).suspend === true ? [metadata.uid] : [],
        ),
      ),
    [workloads],
  )
  const read = useRead(
    kind && suspended.size > 0
      ? () =>
          api.readObjects(connectionId, kind, {
            namespace: scope ?? undefined,
            fields: KUEUE_WORKLOAD_FIELDS,
          })
      : null,
    {
      key: `${connectionId}/${scope ?? ""}`,
      every: "60s",
      active,
      reloads: reconnects,
    },
  )
  const table = read.error ? null : read.value?.table
  const marks = useMemo(
    () =>
      table
        ? new Map(
            table.rows
              .map(kueueWorkloadOf)
              .filter(
                ({ jobUid, queued, localQueue }) =>
                  queued && localQueue && suspended.has(jobUid),
              )
              .map(({ jobUid, localQueue }) => [
                jobUid,
                [
                  {
                    id: "queue",
                    text: `queued in ${localQueue}`,
                    title: `Waiting in the Kueue LocalQueue ${localQueue}`,
                  },
                ],
              ]),
          )
        : undefined,
    [table, suspended],
  )
  return { marks, refresh: read.refresh }
}
