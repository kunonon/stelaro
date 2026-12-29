// Node conditions (same shape as PersistentVolume nodeAffinity and the required part of Pod
// nodeAffinity). Looks only at these conditions, not the whole of the scheduler's decision.
import { list, record, text } from "@/domain/json"
import {
  type Condition,
  conditionHolds,
  labelOf,
  selectorConditions,
} from "@/domain/network-policy"
import { conditionText } from "@/domain/policy-explain"

export interface PlacedNode {
  name: string
  labels: Record<string, string>
}

interface Term {
  labels: Condition[]
  // Fields of the Node itself. The API server accepts only metadata.name.
  fields: Condition[]
}

const conditionsOf = (expressions: unknown) =>
  selectorConditions({ matchExpressions: expressions })

export const nodeTermsOf = (selector: unknown): Term[] =>
  list(record(selector).nodeSelectorTerms).map((term) => ({
    labels: conditionsOf(record(term).matchExpressions),
    fields: conditionsOf(record(term).matchFields),
  }))

// Kubernetes reads with strconv.ParseInt (base 10, 64 bits), so a leading + is accepted and
// out-of-range numbers are not.
function integerOf(value: string | undefined): bigint | null {
  const digits = /^([+-]?)(\d+)$/.exec(value ?? "")
  if (!digits) return null
  const number = BigInt(digits[2]) * (digits[1] === "-" ? -1n : 1n)
  return BigInt.asIntN(64, number) === number ? number : null
}

// Whether one condition matches. null means undecidable because of an unknown operator. Gt and Lt,
// which label selectors lack, match only when both are integers.
function holds(
  condition: Condition,
  labels: Record<string, string>,
): boolean | null {
  const { key, operator, values } = condition
  if (["In", "NotIn", "Exists", "DoesNotExist"].includes(operator))
    return conditionHolds(condition, labels)
  if (operator !== "Gt" && operator !== "Lt") return null
  const value = integerOf(labelOf(labels, key))
  const limit = values.length === 1 ? integerOf(values[0]) : null
  if (value === null || limit === null) return false
  return operator === "Gt" ? value > limit : value < limit
}

// Per term, the conditions and whether they match the Node (null is undecidable). Satisfying all
// conditions of any one term is enough. An empty term matches no Node.
export const checkNodeTerms = (
  selector: unknown,
  { name, labels }: PlacedNode,
): { text: string; fits: boolean | null }[][] =>
  nodeTermsOf(selector).map((term) => [
    ...term.labels.map((condition) => ({
      text: phrase(condition),
      fits: holds(condition, labels),
    })),
    ...term.fields.map((condition) => ({
      text: phrase(condition),
      fits:
        condition.key === "metadata.name"
          ? holds(condition, { "metadata.name": name })
          : null,
    })),
  ])

// Whether the Node can be said to match the conditions. With no conditions at all, any Node
// matches.
export const nodeSelectorMatches = (
  selector: unknown,
  node: PlacedNode,
): boolean =>
  selector === null ||
  selector === undefined ||
  checkNodeTerms(selector, node).some(
    (checked) => checked.length > 0 && checked.every(({ fits }) => fits),
  )

const phrase = (condition: Condition) =>
  condition.operator === "Gt" || condition.operator === "Lt"
    ? `${condition.key} ${condition.operator === "Gt" ? ">" : "<"} ${text(condition.values[0])}`
    : conditionText(condition)

// "topology.kubernetes.io/zone=a". Empty if there are no conditions.
export const nodeSelectorText = (selector: unknown): string =>
  nodeTermsOf(selector)
    .map(({ labels, fields }) => [...labels, ...fields].map(phrase).join(", "))
    .filter((term) => term !== "")
    .join(" or ")
