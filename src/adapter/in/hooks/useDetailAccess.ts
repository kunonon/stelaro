import type { AccessMemory } from "@/adapter/in/hooks/access-memory"
import { heldRefusals } from "@/adapter/in/hooks/held-refusals"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type {
  DetailContext,
  DetailTab,
} from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  type AccessAnswer,
  type AccessDecision,
  type AccessNeed,
  answerOf,
  createNote,
  decisionAnswer,
  deniedText,
  podNeeds,
  questionOn,
} from "@/domain/access"
import { isSameKind, POD_KIND, type ResourceKind } from "@/domain/resource"
import type { ServerVersion } from "@/domain/server-version"

export const SAVE_NEED: AccessNeed = { verb: "update" }
export const ROLL_BACK_NEED: AccessNeed = { verb: "patch" }
// Drain a Node: cordon, and eviction of the Pods on the Node (which can be in any namespace)
export const DRAIN_NEEDS: readonly AccessNeed[] = [
  { verb: "patch" },
  {
    verb: "create",
    subresource: "eviction",
    on: { group: "", plural: "pods" },
  },
]
export const EXEC_NEED: AccessNeed = { verb: "get", subresource: "exec" }
// Creates a Pod to try the template being edited and cleans it up. What is open is a Deployment, so
// the target kind is written.
const PODS = { group: "", plural: "pods" }
export const TRIAL_NEEDS: readonly AccessNeed[] = [
  { verb: "create", on: PODS },
  { verb: "delete", on: PODS },
]
// Creates a Pod to examine the Node, connects and cleans up. What is open is a Node, so the target
// kind is written.
export const NODE_SHELL_NEEDS: readonly AccessNeed[] = [
  ...TRIAL_NEEDS,
  ...podNeeds("shell").map((need) => ({ ...need, on: PODS })),
]
// Forwarding to targets other than Pods also connects to a Pod. The Pod to connect to is chosen
// from the list.
const BACKEND_FORWARD_NEEDS: readonly AccessNeed[] = [
  ...podNeeds("portForward").map((need) => ({ ...need, on: POD_KIND })),
  { verb: "list", on: POD_KIND },
]
export const forwardNeeds = (kind: ResourceKind): readonly AccessNeed[] =>
  isSameKind(kind, POD_KIND) ? podNeeds("portForward") : BACKEND_FORWARD_NEEDS

// Permissions needed by the tab's operations. On clusters with incomplete rule answers, asked one
// by one only when the tab is opened.
const TAB_NEEDS: Partial<Record<DetailTab, readonly AccessNeed[]>> = {
  yaml: [SAVE_NEED],
  terminal: [
    ...podNeeds("shell"),
    ...podNeeds("attach"),
    ...podNeeds("debug"),
    ...podNeeds("debugCopy"),
  ],
  files: [EXEC_NEED],
}

const keyOf = ({ verb, subresource = "", on }: AccessNeed) =>
  `${verb}/${subresource}${on ? ` ${on.plural}.${on.group}` : ""}`

// What the user can do with the open resource. Returns a reason only for operations found to be
// impossible.
// Returns null before the answer arrives, when unreadable or when undecidable, leaving the button
// pressable (the API server returns the rejection reason).
// needs are the permissions required by visible button operations. When the answer is incomplete,
// they are asked one by one in turn.
export function useDetailAccess(
  {
    api,
    connectionId,
    target,
    tab,
    visible,
    reconnects,
    refusals,
  }: DetailContext,
  {
    memory,
    version,
    needs,
  }: {
    memory: AccessMemory
    version: ServerVersion | null
    needs: readonly AccessNeed[]
  },
) {
  const { namespace } = questionOn(target, SAVE_NEED)
  const send = heldRefusals(refusals, reconnects)
  const own = useRead(
    () =>
      memory.recall(`${reconnects} rules ${namespace ?? ""}`, () =>
        send(`own rules ${namespace ?? ""}`, () =>
          api.ownRules(connectionId, namespace),
        ),
      ),
    {
      key: JSON.stringify([connectionId, namespace]),
      every: "open",
      active: visible,
      reloads: reconnects,
    },
  )
  const rules = own.loading || own.error ? null : own.value
  const fromRules = (need: AccessNeed): AccessAnswer =>
    rules ? answerOf(rules, questionOn(target, need)) : "unknown"

  // Those left undecided because the rule answer is incomplete
  const open = rules?.incomplete
    ? [
        ...needs,
        ...((tab === "ports" ? forwardNeeds(target.kind) : TAB_NEEDS[tab]) ??
          []),
      ].filter(
        (need, at, all) =>
          fromRules(need) === "unknown" &&
          all.findIndex((other) => keyOf(other) === keyOf(need)) === at,
      )
    : []
  const review = (question: ReturnType<typeof questionOn>) =>
    memory.recall<AccessDecision>(
      `${reconnects} ${JSON.stringify(question)}`,
      // Whether asking itself is rejected does not depend on the target
      () =>
        send("access review", () => api.reviewAccess(connectionId, question)),
    )
  const ask = async (need: AccessNeed): Promise<AccessAnswer> => {
    const { name, ...any } = questionOn(target, need)
    // If allowed for any name, it can be reused for the next resource
    for (const question of [any, { ...any, name }]) {
      const outcome = await review(question)
      if (outcome.kind === "refused") return "unknown"
      const answer = decisionAnswer(outcome)
      if (answer !== "denied") return answer
    }
    return "denied"
  }
  const single = useRead(
    open.length > 0
      ? async () => {
          const results = await settleLimited(
            open.map((need) => async () => [keyOf(need), await ask(need)]),
          )
          return {
            kind: "read" as const,
            readAt: Date.now(),
            answers: new Map(
              results.flatMap((result) =>
                result.status === "fulfilled"
                  ? [result.value as [string, AccessAnswer]]
                  : [],
              ),
            ),
          }
        }
      : null,
    {
      key: JSON.stringify([
        connectionId,
        target,
        own.readAt,
        open.map(keyOf).sort(),
      ]),
      every: "open",
      active: visible,
    },
  )
  const answerFor = (need: AccessNeed) => {
    const answer = fromRules(need)
    return answer === "unknown"
      ? (single.value?.answers.get(keyOf(need)) ?? answer)
      : answer
  }
  // button is the name of the button that asks permissions again. Work screens hide Refresh, so
  // guide to that screen's button.
  const deniedOn = (
    button: string,
    ...wanted: readonly AccessNeed[]
  ): string | null => {
    const missing = wanted.find((need) => answerFor(need) === "denied")
    return missing
      ? `${deniedText(questionOn(target, missing))} If your access changed, press ${button}.`
      : null
  }
  const denied = (...wanted: readonly AccessNeed[]) =>
    deniedOn("Refresh", ...wanted)
  return {
    denied,
    deniedOn,
    createNote: (...wanted: readonly AccessNeed[]) =>
      createNote(wanted, version, answerFor),
    // Make it pressable after permission is granted
    refresh: () => {
      memory.clear()
      refusals.clear()
      own.refresh()
    },
  }
}
