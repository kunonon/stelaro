import { useMemo } from "react"
import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import {
  ANALYSIS_RUN_FIELDS,
  ARGO_ROLLOUTS_GROUP,
  analysisRunsOf,
  argoRolloutOf,
  isArgoRollout,
} from "@/domain/argo-rollout"
import { uidOf } from "@/domain/overview"

// The steps and AnalysisRun results of an Argo Rollouts Rollout. null for other kinds. Read-only,
// with no operations to advance it.
// Steps are decided only from the object and Pods the detail pane read. AnalysisRuns are read once
// when the section is opened, only when their CRD exists.
export function useArgoRollout(
  {
    api,
    connectionId,
    target,
    kinds,
    kindList,
    object,
    live,
    reconnects,
    refusals,
    isOpen,
    brief,
  }: DetailContext,
  workload: WorkloadSections | null,
) {
  const namespace = target.namespace ?? ""
  const { kind, waiting, absent, error } = listedKind(kinds, kindList, {
    group: ARGO_ROLLOUTS_GROUP,
    kind: "AnalysisRun",
  })
  const read = useRead(
    kind && isArgoRollout(object) && isOpen("analysis-runs", true)
      ? () =>
          heldRefusals(refusals, reconnects)(listOf(kind, namespace), () =>
            api.readObjects(connectionId, kind, {
              namespace,
              fields: ANALYSIS_RUN_FIELDS,
            }),
          )
      : null,
    {
      key: `${connectionId}/${uidOf(object)}`,
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  const members = workload?.members ?? null
  const steps = useMemo(() => argoRolloutOf(object, members), [object, members])
  const table = read.value?.table ?? null
  const runs = useMemo(
    () =>
      table &&
      analysisRunsOf(
        object,
        table.rows.map(({ object }) => object),
      ),
    [object, table],
  )
  if (!steps) return null
  return {
    steps,
    namespace,
    // Without the CRD, the whole section is not shown
    analysis: absent
      ? null
      : {
          runs,
          truncated: table?.truncated ?? false,
          loading: waiting || read.loading,
          readAt: read.readAt,
          error: kind || waiting ? brief(read.error) : error,
        },
    refresh: () => {
      refusals.clear()
      read.refresh()
    },
  }
}

export type ArgoRolloutValue = NonNullable<ReturnType<typeof useArgoRollout>>
