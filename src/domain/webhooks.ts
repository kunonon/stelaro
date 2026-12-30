// How admission webhook configurations (admissionregistration.k8s.io/v1) are read, and the
// conditions that cause trouble if it stops.
import { isRecord, list, record, text, texts } from "@/domain/json"
import { matchesSelector, selectorConditions } from "@/domain/network-policy"
import { conditionText } from "@/domain/policy-explain"

export const WEBHOOK_GROUP = "admissionregistration.k8s.io"
export const WEBHOOK_KINDS = [
  "ValidatingWebhookConfiguration",
  "MutatingWebhookConfiguration",
] as const

export interface Webhook {
  name: string
  // If unwritten, the API defaults Fail and 10 seconds.
  failurePolicy: string
  timeoutSeconds: number
  // Targeted operations and kinds. One line per rule.
  appliesTo: string[]
  // Whether Pod creation is targeted.
  coversPodCreation: boolean
  // The in-cluster callee. null for ones called by url.
  service: {
    namespace: string
    name: string
    port: number
    path: string
  } | null
  url: string
  // null if there is no filtering (applies to everything).
  namespaceSelector: unknown
  // Text of filter conditions. Empty if none.
  selectorNotes: string[]
  matchConditions: string[]
}

// texts drops empty strings, so not used (the core group is an empty string).
const has = (values: unknown, ...wanted: string[]): boolean =>
  list(values).some((value) => wanted.includes(value as string))

const coversPods = (rule: Record<string, unknown>): boolean =>
  rule.scope !== "Cluster" &&
  has(rule.operations, "CREATE", "*") &&
  has(rule.apiGroups, "", "*") &&
  has(rule.apiVersions, "v1", "*") &&
  has(rule.resources, "pods", "*", "*/*")

function ruleText(rule: Record<string, unknown>): string {
  const groups = list(rule.apiGroups).map(text)
  const targets = texts(rule.resources).flatMap((resource) =>
    groups.map((group) => (group ? `${resource}.${group}` : resource)),
  )
  const scope =
    rule.scope === "Cluster"
      ? " (cluster-scoped only)"
      : rule.scope === "Namespaced"
        ? " (namespaced only)"
        : ""
  return `${texts(rule.operations).join(", ")}: ${targets.join(", ")}${scope}`
}

const conditionsText = (selector: unknown): string =>
  selectorConditions(selector).map(conditionText).join(", ")

export function webhooksOf(object: unknown): Webhook[] {
  return list(record(object).webhooks)
    .filter(isRecord)
    .map((hook) => {
      const client = record(hook.clientConfig)
      const service = isRecord(client.service) ? client.service : null
      const rules = list(hook.rules).filter(isRecord)
      const namespaces = conditionsText(hook.namespaceSelector)
      const objects = conditionsText(hook.objectSelector)
      return {
        name: text(hook.name),
        failurePolicy: text(hook.failurePolicy) || "Fail",
        timeoutSeconds:
          typeof hook.timeoutSeconds === "number" ? hook.timeoutSeconds : 10,
        appliesTo: rules.map(ruleText),
        coversPodCreation: rules.some(coversPods),
        service: service && {
          namespace: text(service.namespace),
          name: text(service.name),
          port: typeof service.port === "number" ? service.port : 443,
          path: text(service.path),
        },
        url: text(client.url),
        namespaceSelector: namespaces === "" ? null : hook.namespaceSelector,
        selectorNotes: [
          ...(namespaces ? [`Namespaces: ${namespaces}`] : []),
          ...(objects ? [`Objects: ${objects}`] : []),
        ],
        matchConditions: list(hook.matchConditions).map((condition) =>
          text(record(condition).name),
        ),
      }
    })
}

// Conditions that cause trouble if it stops. labels are those of the Service's namespace, null if
// unreadable. unsure is text saying something cannot be decided.
export function webhookWarnings(
  hook: Webhook,
  backend: { ready: number | null; nodes: readonly string[] } | null,
  labels: Record<string, string> | null,
): { warnings: string[]; unsure: string[] } {
  const warnings: string[] = []
  const unsure: string[] = []
  const fails = hook.failurePolicy === "Fail"
  if (hook.matchConditions.length > 0)
    unsure.push("Can't determine which requests match the matchConditions")
  // For those calling outside by url, neither the callee's state nor whether it blocks its own
  // recovery can be decided.
  if (!hook.service) return { warnings, unsure }
  if (backend) {
    const { ready, nodes } = backend
    if (fails && ready === 0) warnings.push("No ready backend")
    const [first] = nodes
    if (ready && first && nodes.every((node) => node === first))
      warnings.push(`All backends on ${first}`)
  }
  if (fails && hook.coversPodCreation && hook.matchConditions.length === 0) {
    if (hook.namespaceSelector !== null && labels === null)
      unsure.push("Can't determine whether it can block its own recovery")
    else if (
      hook.namespaceSelector === null ||
      matchesSelector(hook.namespaceSelector, labels ?? {})
    )
      warnings.push("Can block its own recovery")
  }
  return { warnings, unsure }
}

// The webhook name in a rejection reason text. Two forms: rejected after responding, and failed to
// call. null if absent.
export function webhookNameIn(reason: string): string | null {
  const found =
    /admission webhook "([^"]+)" denied the request/i.exec(reason) ??
    /failed calling webhook "([^"]+)"/i.exec(reason)
  return found?.[1] ?? null
}
