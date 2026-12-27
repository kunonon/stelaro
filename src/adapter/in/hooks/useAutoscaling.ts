import { useMemo } from "react"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { AUTOSCALER, autoscalerOf } from "@/domain/autoscaler"
import { scalingStateOf } from "@/domain/autoscaler-status"
import { record } from "@/domain/json"

export const isAutoscaler = ({
  group,
  kind,
}: {
  group: string
  kind: string
}) => group === AUTOSCALER.group && kind === AUTOSCALER.kind

// The HorizontalPodAutoscaler's range, current state and metrics. Decided from the object alone;
// sends no requests.
export function useAutoscaling({ object, target }: DetailContext) {
  return useMemo(() => {
    if (!isAutoscaler(target.kind) || !object) return null
    const { desiredReplicas } = record(record(object).status)
    return {
      autoscaler: autoscalerOf(object),
      namespace: target.namespace ?? "",
      desired: typeof desiredReplicas === "number" ? desiredReplicas : null,
      state: scalingStateOf(object),
      refresh: undefined,
    }
  }, [object, target.kind, target.namespace])
}

export type AutoscalingValue = NonNullable<ReturnType<typeof useAutoscaling>>
