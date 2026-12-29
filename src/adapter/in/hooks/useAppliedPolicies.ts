import { useMemo } from "react"
import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import { useAutoscalers } from "@/adapter/in/hooks/useAutoscalers"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { type ReadEvery, useRead } from "@/adapter/in/hooks/useRead"
import { useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import {
  APPLIED_SERVICE_FIELDS,
  appliedLines,
  appliedSectionOf,
  DISRUPTION_BUDGET,
  DISRUPTION_BUDGET_FIELDS,
  NETWORK_POLICY_FIELDS,
  templateLabelsOf,
} from "@/domain/applied"
import { uidOf } from "@/domain/overview"
import { cappedNote } from "@/domain/read-note"
import {
  NETWORK_POLICY_KIND,
  type ResourceKind,
  SERVICE_KIND,
} from "@/domain/resource"

// The Services, HPAs, PodDisruptionBudgets and NetworkPolicies applying to a workload. null for
// inapplicable kinds.
// While the section is open, read per kind every 60 seconds. Even if some kinds are unreadable, the
// others are shown.
export function useAppliedPolicies(context: DetailContext) {
  const { target, object, kinds, kindList, live, isOpen, brief } = context
  const section = appliedSectionOf(target.kind)
  const labels = useMemo(() => templateLabelsOf(object), [object])
  const wanted =
    section !== null &&
    uidOf(object) !== "" &&
    isOpen("applied", section.initiallyOpen)
  // Without a template, kinds decided by labels cannot be matched, so they are not read
  const byLabels = wanted && labels !== null
  const budget = listedKind(kinds, kindList, DISRUPTION_BUDGET)

  const services = useNamespaceList(
    context,
    byLabels ? SERVICE_KIND : null,
    "Services",
    APPLIED_SERVICE_FIELDS,
  )
  const autoscalers = useAutoscalers(context, { wanted, active: live })
  const budgets = useNamespaceList(
    context,
    byLabels ? budget.kind : null,
    "PodDisruptionBudgets",
    DISRUPTION_BUDGET_FIELDS,
  )
  const policies = useNamespaceList(
    context,
    byLabels ? NETWORK_POLICY_KIND : null,
    "NetworkPolicies",
    NETWORK_POLICY_FIELDS,
  )
  // If a re-read fails, do not present the previous value as the current configuration
  const scalers = autoscalers.error ? null : autoscalers.autoscalers
  const lines = useMemo(
    () =>
      wanted
        ? appliedLines(object, {
            services: services.items,
            budgets: budgets.items,
            policies: policies.items,
            autoscalers: scalers,
          })
        : [],
    [wanted, object, services.items, budgets.items, policies.items, scalers],
  )
  const paused = useRefreshMode() === "paused"

  if (section === null || !object) return null
  const lists = byLabels
    ? [
        services,
        {
          what: "HorizontalPodAutoscalers",
          ...autoscalers,
          items: scalers,
        },
        {
          ...budgets,
          error: budgets.error || brief(budget.error),
        },
        policies,
      ]
    : [{ what: "HorizontalPodAutoscalers", ...autoscalers, items: scalers }]
  const times = lists.flatMap(({ readAt }) => (readAt === null ? [] : [readAt]))
  return {
    initiallyOpen: section.initiallyOpen,
    lines,
    // The HPA list the section keeps reading now. null if not reading. Used so that the Scale in
    // the heading does not read the same list separately.
    autoscalers: wanted && live ? autoscalers : null,
    // The template is not on this resource, so labels cannot be matched
    unmatched: labels === null,
    unread: lists.flatMap(({ what, error }) =>
      error ? [`Can't read ${what}: ${error}`] : [],
    ),
    capped: lists.flatMap(({ what, truncated }) =>
      truncated ? [cappedNote(what)] : [],
    ),
    loading:
      wanted && lists.some(({ items, error }) => items === null && !error),
    readAt: paused && times.length > 0 ? Math.min(...times) : null,
    refresh: () => {
      for (const list of [services, autoscalers, budgets, policies])
        list.refresh()
    },
  }
}

export type AppliedSectionValue = NonNullable<
  ReturnType<typeof useAppliedPolicies>
>

// All of one kind in the target namespace. Not read while kind is null.
// If active is omitted, read only while the overview is shown. The YAML forecast reads while YAML
// is shown, so it passes it.
export function useNamespaceList(
  {
    api,
    connectionId,
    target: { namespace },
    live,
    reconnects,
    refusals,
    brief,
    created,
  }: DetailContext,
  kind: ResourceKind | null,
  what: string,
  fields: readonly string[],
  {
    active = live,
    every = "60s",
  }: { active?: boolean; every?: ReadEvery } = {},
) {
  const { value, readAt, error, refresh } = useRead(
    kind && namespace !== null
      ? () =>
          heldRefusals(refusals, reconnects)(listOf(kind, namespace), () =>
            api.readObjects(connectionId, kind, { namespace, fields }),
          )
      : null,
    {
      key: `${connectionId}/${namespace}`,
      every,
      active,
      // Do not show a Service and so on just created in this tab as "none" until the next re-read
      reloads: reconnects + created.length,
    },
  )
  const table = error ? undefined : value?.table
  const items = useMemo(
    () => table?.rows.map((row) => row.object) ?? null,
    [table],
  )
  return {
    what,
    items,
    readAt,
    error: brief(error),
    truncated: table?.truncated ?? false,
    refresh: () => {
      refusals.clear()
      refresh()
    },
  }
}
