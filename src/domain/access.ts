// Judges what you can do. Decided from the list of rules (SelfSubjectRulesReview) and answers to
// individual queries.
import {
  allows,
  allowsSome,
  type RbacRequest,
  type ResourceRule,
  resourceName,
} from "@/domain/rbac"
import { namespaceOfRow, type ResourceRef } from "@/domain/resource"
import { isAtLeast, type ServerVersion } from "@/domain/server-version"

// The user of this connection as recognized by the API server.
export interface Identity {
  // Whether there is an API to ask identity (from 1.28). If not, the other fields are empty.
  supported: boolean
  username: string
  uid: string
  groups: string[]
  // Extra information that differs by authentication method. Names are as returned.
  extra: Record<string, string[]>
}

// The rules that apply to you. If incomplete, something not here may still be possible.
export interface OwnRules {
  rules: ResourceRule[]
  incomplete: boolean
}

// One action. If namespace is null, the whole cluster or all namespaces.
export interface AccessQuestion extends RbacRequest {
  namespace: string | null
}

// The answer to a query for one action.
export interface AccessDecision {
  allowed: boolean
  reason: string
  // A failure during evaluation. If present, a not-allowed answer is not certain.
  evaluationError: string
}

// some means only for some names.
export type AccessAnswer = "allowed" | "some" | "denied" | "unknown"

// Decided from the rules. If no name is passed, checks whether any name is possible.
export function answerOf(
  { rules, incomplete }: OwnRules,
  question: RbacRequest,
): AccessAnswer {
  if (rules.some((rule) => allows(rule, question))) return "allowed"
  if (
    question.name === undefined &&
    rules.some((rule) => allowsSome(rule, question))
  )
    return "some"
  return incomplete ? "unknown" : "denied"
}

export const decisionAnswer = ({
  allowed,
  evaluationError,
}: AccessDecision): AccessAnswer =>
  allowed ? "allowed" : evaluationError ? "unknown" : "denied"

// The answer for an action needing all. Impossible if even one is rejected.
export const allOf = (answers: readonly AccessAnswer[]): AccessAnswer =>
  (["denied", "unknown", "some"] as const).find((answer) =>
    answers.includes(answer),
  ) ?? "allowed"

// The permission needed for an action on the open resource.
export interface AccessNeed {
  verb: string
  subresource?: string
  // If the action is on another kind in the same namespace rather than the open resource, that kind
  // (creating a snapshot).
  on?: { group: string; plural: string }
}

export const POD_ACTIONS = [
  { id: "logs", needs: [{ verb: "get", subresource: "log" }] },
  { id: "shell", needs: [{ verb: "get", subresource: "exec" }] },
  { id: "attach", needs: [{ verb: "get", subresource: "attach" }] },
  { id: "portForward", needs: [{ verb: "get", subresource: "portforward" }] },
  {
    // Add a container, then connect to it.
    id: "debug",
    needs: [
      { verb: "patch", subresource: "ephemeralcontainers" },
      { verb: "get", subresource: "attach" },
    ],
  },
  {
    // Create a copy and connect with a shell. This may be possible even when a container cannot be
    // added.
    id: "debugCopy",
    needs: [{ verb: "create" }, { verb: "get", subresource: "exec" }],
  },
] as const satisfies readonly { id: string; needs: readonly AccessNeed[] }[]
export type PodActionId = (typeof POD_ACTIONS)[number]["id"]
export const podNeeds = (id: PodActionId): readonly AccessNeed[] =>
  POD_ACTIONS.find((action) => action.id === id)?.needs ?? []

const UPGRADES = ["exec", "attach", "portforward"]

// Actions connecting to a Pod are sent with a WebSocket GET. From 1.35, create permission is also
// checked (some clusters turn the feature off).
// It is known to be unnecessary only up to 1.34.
export function createNeed<Need extends AccessNeed>(
  need: Need,
  version: ServerVersion | null | undefined,
): Need | null {
  return need.verb === "get" &&
    UPGRADES.includes(need.subresource ?? "") &&
    isAtLeast(version, 35) !== false
    ? { ...need, verb: "create" }
    : null
}

// The answer for an action connecting to a Pod. When only create is missing, some clusters still
// work, so do not say impossible.
export function connectAnswer(
  needs: readonly AccessNeed[],
  version: ServerVersion | null | undefined,
  ask: (need: AccessNeed) => AccessAnswer,
): AccessAnswer {
  const base = allOf(needs.map(ask))
  if (base === "denied") return base
  const extra = allOf(
    needs.flatMap((need) => {
      const create = createNeed(need, version)
      return create ? [ask(create)] : []
    }),
  )
  return extra === "denied" ? "unknown" : allOf([base, extra])
}

// The form for asking about an action on the open resource. The API server treats an action on a
// Namespace itself as an action inside that namespace.
export const questionOn = (
  target: ResourceRef,
  need: AccessNeed,
): AccessQuestion => ({
  verb: need.verb,
  group: (need.on ?? target.kind).group,
  resource: (need.on ?? target.kind).plural,
  ...(need.subresource && { subresource: need.subresource }),
  namespace: namespaceOfRow(target.kind, target),
  // The name of another kind about to be created does not exist yet.
  ...(!need.on && { name: target.name }),
})

// "pods/exec", "deployments.apps/scale".
export const accessResource = ({
  group,
  resource,
  subresource,
}: Pick<RbacRequest, "group" | "resource" | "subresource">) =>
  resourceName(group, subresource ? `${resource}/${subresource}` : resource)

// "get pods/log in namespace shop"
export const questionText = (question: AccessQuestion): string =>
  `${question.verb} ${accessResource(question)} ${question.namespace === null ? "cluster-wide" : `in namespace ${question.namespace}`}`

export const deniedText = (question: AccessQuestion): string =>
  `You are not allowed to ${questionText(question)}.`

// A note for an action connecting to a Pod when get is present but create is found missing. Some
// clusters still work, so do not say impossible.
// Empty if none.
export function createNote(
  needs: readonly AccessNeed[],
  version: ServerVersion | null,
  ask: (need: AccessNeed) => AccessAnswer,
): string {
  const lacking = needs.flatMap((need) => {
    const create = createNeed(need, version)
    return create && ask(need) === "allowed" && ask(create) === "denied"
      ? [`pods/${need.subresource}`]
      : []
  })
  const names = [...new Set(lacking)]
  return names.length === 0
    ? ""
    : `You can get ${names.join(" and ")} but not create ${names.length === 1 ? "it" : "them"}. Kubernetes 1.35 and later may also need create.`
}
