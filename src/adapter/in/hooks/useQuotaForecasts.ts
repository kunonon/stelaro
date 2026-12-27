import { useMemo } from "react"
import { useNamespaceList } from "@/adapter/in/hooks/useAppliedPolicies"
import type { ForecastContext } from "@/adapter/in/hooks/useManifestForecasts"
import type { LimitRanges } from "@/domain/autoscaler-forecast"
import type { Forecast } from "@/domain/forecast"
import { LIMIT_RANGE_FIELDS, LIMIT_RANGE_KIND } from "@/domain/limit-range"
import {
  changesQuotaUse,
  quotaForecasts,
  quotaUnknown,
} from "@/domain/quota-forecast"
import { cappedNote, unreadNote } from "@/domain/read-note"
import {
  RESOURCE_QUOTA_FIELDS,
  RESOURCE_QUOTA_KIND,
} from "@/domain/resource-quota"
import { changesResources } from "@/domain/template-resources"

// LimitRange that fills in unwritten requests and limits. Read only when replicas or size is
// changed, while YAML is shown. Used by the quota and HPA forecasts.
export function useLimitRanges(context: ForecastContext): LimitRanges {
  const { change, yamlLive } = context
  const { items, error, truncated } = useNamespaceList(
    context,
    changesResources(change) || changesQuotaUse(change)
      ? LIMIT_RANGE_KIND
      : null,
    "LimitRanges",
    LIMIT_RANGE_FIELDS,
    { active: yamlLive, every: "open" },
  )
  return truncated
    ? { items: null, error: cappedNote("LimitRanges") }
    : { items, error }
}

// Estimate of whether the Pods after saving fit in what remains of the ResourceQuota. Does not stop
// saving.
export function useQuotaForecasts(
  context: ForecastContext,
  ranges: LimitRanges,
): Forecast[] | null {
  const { change, yamlLive } = context
  const wanted = changesQuotaUse(change)
  const { items, error, truncated } = useNamespaceList(
    context,
    wanted ? RESOURCE_QUOTA_KIND : null,
    "ResourceQuotas",
    RESOURCE_QUOTA_FIELDS,
    { active: yamlLive, every: "open" },
  )
  return useMemo(() => {
    if (!wanted) return null
    const reason = error
      ? unreadNote("ResourceQuotas", error)
      : ranges.error
        ? unreadNote("LimitRanges", ranges.error)
        : truncated
          ? cappedNote("ResourceQuotas")
          : ""
    if (reason) return [quotaUnknown(reason)]
    if (items === null || ranges.items === null)
      return [quotaUnknown("Reading ResourceQuotas and LimitRanges…")]
    return quotaForecasts(change, { quotas: items, ranges: ranges.items })
  }, [wanted, change, items, error, truncated, ranges.items, ranges.error])
}
