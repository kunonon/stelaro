import { useMemo } from "react"
import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { kindReadError } from "@/adapter/in/hooks/useManagedBy"
import type { ForecastContext } from "@/adapter/in/hooks/useManifestForecasts"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  AUTOSCALER,
  AUTOSCALER_FIELDS,
  type Autoscaler,
  autoscalerForecasts,
  autoscalerOf,
  changesReplicas,
} from "@/domain/autoscaler"
import {
  type LimitRanges,
  requestForecasts,
} from "@/domain/autoscaler-forecast"
import type { Forecast } from "@/domain/forecast"
import { cappedNote, unreadNote } from "@/domain/read-note"
import { changesResources } from "@/domain/template-resources"

const WHAT = "HorizontalPodAutoscalers"

export interface Autoscalers {
  // Those in the target namespace. null if not read yet.
  autoscalers: Autoscaler[] | null
  readAt: number | null
  // Why it could not be read. If there is a previously read value, returned together with it.
  error: string
  // Cut off at the count limit, only partial
  truncated: boolean
  refresh: () => void
}

// The HorizontalPodAutoscalers in the open resource's namespace. Read every 60 seconds.
// wanted is true only while needed; active says whether the screen using it is shown.
export function useAutoscalers(
  {
    api,
    connectionId,
    target,
    kinds,
    kindList,
    reconnects,
    refusals,
    brief,
  }: Pick<
    DetailContext,
    | "api"
    | "connectionId"
    | "target"
    | "kinds"
    | "kindList"
    | "reconnects"
    | "refusals"
    | "brief"
  >,
  { wanted, active }: { wanted: boolean; active: boolean },
): Autoscalers {
  const { namespace } = target
  const kind = wanted
    ? kinds.find(
        ({ group, kind }) =>
          group === AUTOSCALER.group && kind === AUTOSCALER.kind,
      )
    : undefined
  const { value, readAt, error, refresh } = useRead(
    kind && namespace !== null
      ? () =>
          heldRefusals(refusals, reconnects)(listOf(kind, namespace), () =>
            api.readObjects(connectionId, kind, {
              namespace,
              fields: AUTOSCALER_FIELDS,
            }),
          )
      : null,
    {
      key: `${connectionId}/${namespace}`,
      every: "60s",
      active,
      reloads: reconnects,
    },
  )
  const table = value?.table
  const autoscalers = useMemo(
    () => table?.rows.map((row) => autoscalerOf(row.object)) ?? null,
    [table],
  )
  // When the kind is not found. No reason while waiting for the list.
  const missing =
    wanted && !kind && !(kindList.unread && !kindList.error)
      ? kindReadError(kindList, AUTOSCALER.group)
      : null
  // If the kind list was read and it is not found, there are no HPAs at all. A resource without a
  // namespace is not an HPA target.
  const none =
    wanted &&
    (namespace === null || (!kind && !kindList.unread && missing === null))
  return {
    autoscalers: none ? [] : autoscalers,
    readAt,
    error: brief(missing ?? error),
    truncated: table?.truncated ?? false,
    refresh: () => {
      refusals.clear()
      refresh()
    },
  }
}

// What is not yet verified about whether an HPA decides the replicas. Empty once verified.
export function autoscalerNotes({
  autoscalers,
  error,
  truncated,
}: Pick<Autoscalers, "autoscalers" | "error" | "truncated">): string[] {
  return [
    ...(error
      ? [
          // If there is a previously read HPA, keep showing it and write only that it could not be
          // re-read
          `${autoscalers === null ? "Can't tell if an autoscaler changes spec.replicas. " : ""}${unreadNote(WHAT, error)}`,
        ]
      : autoscalers === null
        ? ["Checking whether a HorizontalPodAutoscaler sets spec.replicas…"]
        : []),
    ...(truncated ? [cappedNote(WHAT)] : []),
  ]
}

// Why the HPA's reaction to changing requests cannot be determined. Empty once verified.
function requestNotes({
  autoscalers,
  error,
  truncated,
}: Pick<Autoscalers, "autoscalers" | "error" | "truncated">): string[] {
  const reason = error
    ? unreadNote(WHAT, error)
    : autoscalers === null
      ? "Reading HorizontalPodAutoscalers…"
      : truncated
        ? cappedNote(WHAT)
        : ""
  return reason
    ? [`Cannot determine how autoscalers react to the new requests. ${reason}`]
    : []
}

// Forecasts that an HPA may revert a replicas change and may change the replica count when requests
// change. Not read until changed.
// ranges is the LimitRange that fills unwritten requests.
// Shown also for other kinds with Pods (custom workloads) if an HPA targets them.
export function useAutoscalerForecasts(
  context: ForecastContext,
  ranges: LimitRanges,
): Forecast[] | null {
  const { change, yamlLive } = context
  // Even with a controller owner, write replicas if an HPA targets it directly
  const scales = changesReplicas(change)
  const resizes = changesResources(change)
  const wanted = scales || resizes
  const { autoscalers, error, truncated } = useAutoscalers(context, {
    wanted,
    active: yamlLive,
  })
  return useMemo(() => {
    if (!wanted) return null
    const read = { autoscalers, error, truncated }
    const notes = [
      ...(scales ? autoscalerNotes(read) : []),
      ...(resizes ? requestNotes(read) : []),
    ].map(
      (text): Forecast => ({
        id: `autoscalers:${text}`,
        group: "counts",
        tone: "note",
        text,
        details: [],
      }),
    )
    const items = [
      ...autoscalerForecasts(autoscalers ?? [], change),
      // If a re-read failed, do not estimate from the previous status
      ...requestForecasts(error ? [] : (autoscalers ?? []), change, {
        items: ranges.items,
        error: ranges.error,
      }),
      ...notes,
    ]
    return items.length > 0 ? items : null
  }, [
    wanted,
    scales,
    resizes,
    autoscalers,
    error,
    truncated,
    change,
    ranges.items,
    ranges.error,
  ])
}
