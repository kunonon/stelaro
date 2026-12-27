import { useMemo } from "react"
import { useAutoscalerForecasts } from "@/adapter/in/hooks/useAutoscalers"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import {
  useLimitRanges,
  useQuotaForecasts,
} from "@/adapter/in/hooks/useQuotaForecasts"
import { useScheduleForecasts } from "@/adapter/in/hooks/useScheduleForecasts"
import { useSelectorForecasts } from "@/adapter/in/hooks/useSelectorForecasts"
import {
  type Forecast,
  type ForecastInput,
  type ManifestForecasts,
  sortForecasts,
} from "@/domain/forecast"
import { hasPodImpact, podImpact } from "@/domain/pod-impact"
import { hasTemplateImpact, templateImpact } from "@/domain/template-impact"

export interface ForecastContext extends DetailContext {
  // What the save changes.
  change: ForecastInput
  // Changes in NetworkPolicy reachability (items of usePolicyPreview). Read on request, so the
  // caller holds them. null until requested.
  reachability?: Forecast[] | null
}

// Forecast of what saving causes. To add a forecast, create a function or hook in use<Topic>.ts and
// add 1 line here. Order is decided by the group of Forecast. They are not called conditionally;
// they return null for kinds they do not apply to. For kinds where no forecast applies, returns
// null and the UI shows no row at all (it cannot be said there is no impact).
export function useManifestForecasts(
  context: ForecastContext,
): ManifestForecasts | null {
  const { change } = context
  const ranges = useLimitRanges(context)
  const found = [
    usePodImpact(context),
    useAutoscalerForecasts(context, ranges),
    useQuotaForecasts(context, ranges),
    useSelectorForecasts(context),
    useScheduleForecasts(context),
    context.reachability ?? null,
  ].filter((items) => items !== null)
  if (found.length === 0) return null
  if (typeof change === "string") return { state: change }
  return { state: "ready", items: sortForecasts(found.flat()) }
}

// Pod replacement and replicas. For kinds that do not replace existing Pods, when the changed
// template starts being used.
function usePodImpact({ object, change }: ForecastContext): Forecast[] | null {
  return useMemo(
    () =>
      !hasPodImpact(object) && !hasTemplateImpact(object)
        ? null
        : typeof change === "string"
          ? []
          : (podImpact(change) ?? templateImpact(change)),
    [object, change],
  )
}
