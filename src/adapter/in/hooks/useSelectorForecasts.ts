import { useMemo } from "react"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import { useNamespaceList } from "@/adapter/in/hooks/useAppliedPolicies"
import type { ForecastContext } from "@/adapter/in/hooks/useManifestForecasts"
import {
  APPLIED_SERVICE_FIELDS,
  DISRUPTION_BUDGET,
  DISRUPTION_BUDGET_FIELDS,
  NETWORK_POLICY_FIELDS,
} from "@/domain/applied"
import type { Forecast } from "@/domain/forecast"
import { cappedNote } from "@/domain/read-note"
import { NETWORK_POLICY_KIND, POD_KIND, SERVICE_KIND } from "@/domain/resource"
import { SERVICE_POD_FIELDS } from "@/domain/row-fields"
import {
  needsOtherPods,
  podSelectorForecasts,
  selectorEdit,
  serviceSelectorForecasts,
} from "@/domain/selector-impact"

const note = (id: string, text: string, details: string[] = []): Forecast => ({
  id: `selector:${id}`,
  group: "traffic",
  tone: "note",
  text: `Selector impact: ${text}`,
  details,
})

// Forecast of what drops out of selection and what newly matches when labels, selectors or port
// names change. Reads only when changed, while YAML is shown. null if unchanged.
export function useSelectorForecasts(
  context: ForecastContext,
): Forecast[] | null {
  const { change, object, kinds, kindList, yamlLive, brief } = context
  const edit = useMemo(
    () => (typeof change === "string" ? null : selectorEdit(change)),
    [change],
  )
  const byPods = edit?.type === "pods"
  const budget = listedKind(kinds, kindList, DISRUPTION_BUDGET)
  const options = { active: yamlLive }
  const services = useNamespaceList(
    context,
    byPods ? SERVICE_KIND : null,
    "Services",
    APPLIED_SERVICE_FIELDS,
    options,
  )
  const budgets = useNamespaceList(
    context,
    byPods ? budget.kind : null,
    "PodDisruptionBudgets",
    DISRUPTION_BUDGET_FIELDS,
    options,
  )
  const policies = useNamespaceList(
    context,
    byPods ? NETWORK_POLICY_KIND : null,
    "NetworkPolicies",
    // Matching ports referred to by name also needs the receiving side's rules.
    [...NETWORK_POLICY_FIELDS, "spec/ingress"],
    options,
  )
  const reads = useMemo(
    () => ({
      services: services.items,
      budgets: budgets.items,
      policies: policies.items,
    }),
    [services.items, budgets.items, policies.items],
  )
  const wantsPods = edit !== null && needsOtherPods(edit, reads)
  const pods = useNamespaceList(
    context,
    wantsPods ? POD_KIND : null,
    "Pods",
    SERVICE_POD_FIELDS,
    { active: yamlLive, every: "open" },
  )
  const budgetError = budgets.error || brief(budget.error)
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list is recreated on every render, so only its contents are compared
  return useMemo(() => {
    if (edit === null) return null
    const podGap =
      pods.error ||
      (pods.truncated ? cappedNote("Pods").replace(/\.$/, "") : "")
    const podList = { items: pods.items, gap: podGap }
    const lists = [
      ...(edit.type === "pods"
        ? [
            services,
            // In a cluster without the kind, there is nothing to read.
            ...(budget.kind || budgetError
              ? [{ ...budgets, error: budgetError }]
              : []),
            policies,
          ]
        : []),
      ...(wantsPods ? [pods] : []),
    ]
    if (
      // While waiting for the list of kinds, it is not even known whether PodDisruptionBudget
      // exists.
      (edit.type === "pods" && budget.waiting) ||
      lists.some(({ items, error }) => items === null && error === "")
    )
      return [note("reading", "checking what is selected…")]
    const incomplete = lists.flatMap(({ what, error, truncated }) =>
      error
        ? [`Can't check ${what}: ${error}`]
        : truncated
          ? [cappedNote(what)]
          : [],
    )
    return [
      ...(edit.type === "service"
        ? serviceSelectorForecasts(edit, podList)
        : podSelectorForecasts(
            object,
            edit,
            reads,
            podList,
            incomplete.length === 0,
          )),
      ...(incomplete.length > 0
        ? [note("unread", "not everything could be checked", incomplete)]
        : []),
      ...(edit.type === "pods"
        ? [
            note(
              "scope",
              "selectors in custom resources and port names in other policies' egress rules are not checked",
            ),
          ]
        : []),
    ]
  }, [
    edit,
    object,
    reads,
    wantsPods,
    budget.kind,
    budget.waiting,
    budgetError,
    services.error,
    services.truncated,
    budgets.truncated,
    policies.error,
    policies.truncated,
    pods.items,
    pods.error,
    pods.truncated,
  ])
}
