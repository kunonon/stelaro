import { useEffect, useRef, useState } from "react"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  type AccessAnswer,
  type AccessNeed,
  type AccessQuestion,
  accessResource,
  answerOf,
  connectAnswer,
  createNeed,
  createNote,
  decisionAnswer,
  type OwnRules,
  POD_ACTIONS,
  type PodActionId,
} from "@/domain/access"
import { errorMessage } from "@/domain/error-text"
import { kindKey, POD_KIND, type ResourceKind } from "@/domain/resource"
import type { ServerVersion } from "@/domain/server-version"
import type { ClusterApi } from "@/port/cluster-api"

const KIND_VERBS = ["list", "create", "update", "delete"] as const
type KindVerb = (typeof KIND_VERBS)[number]

export interface AccessRow {
  key: string
  // Kind name, and the group that tells apart kinds of the same name.
  label: string
  group: string
  answers: Record<KindVerb, AccessAnswer>
  // Those not determined by rules and asked one at a time. Empty if none.
  undecided: AccessQuestion[]
  asking: boolean
}

export interface PodActionRow {
  id: PodActionId
  answer: AccessAnswer
  // The answer is not yet determined because it is being asked.
  asking: boolean
  // Permissions needed ("get and create pods/exec").
  needs: string
  // Reason it cannot be determined. Empty if none.
  note: string
}

// When the rules could not be read, treated as an undetermined answer so that they can be asked one
// at a time.
const UNREAD: OwnRules = { rules: [], incomplete: true }

const keyOf = (question: AccessQuestion) => JSON.stringify(question)

const questionOf = (
  { group, plural }: ResourceKind,
  { verb, subresource }: AccessNeed,
  namespace: string | null,
): AccessQuestion => ({
  verb,
  group,
  resource: plural,
  ...(subresource && { subresource }),
  namespace,
})

// Rules of one scope, and the answers asked one at a time afterwards.
function useScopeAccess(
  api: Pick<ClusterApi, "ownRules" | "reviewAccess">,
  connectionId: string,
  scope: { namespace: string | null; open: boolean },
  { active, reconnects }: { active: boolean; reconnects: number },
) {
  const { namespace } = scope
  const own = useRead(
    scope.open ? () => api.ownRules(connectionId, namespace) : null,
    {
      key: JSON.stringify([connectionId, namespace, reconnects]),
      every: "open",
      active,
    },
  )
  // Number of times the rules finished being read. Also advances when a re-read is refused.
  const [reads, setReads] = useState({ loading: own.loading, count: 0 })
  if (reads.loading !== own.loading)
    setReads({
      loading: own.loading,
      count: reads.count + (own.loading ? 0 : 1),
    })
  // Asked answers. Discarded when the rules are re-read.
  const slot = `${namespace ?? ""}|${reconnects}|${reads.count}`
  const [held, setHeld] = useState<{
    slot: string
    answers: ReadonlyMap<string, AccessAnswer | "asking">
    error: string
  }>({ slot, answers: new Map(), error: "" })
  const now = held.slot === slot ? held : null
  const latest = useRef(slot)
  useEffect(() => {
    latest.current = slot
    return () => {
      latest.current = ""
    }
  }, [slot])
  const rules = own.value ?? (own.error ? UNREAD : null)

  const answer = (question: AccessQuestion): AccessAnswer => {
    if (!rules) return "unknown"
    const known = answerOf(rules, question)
    if (known !== "unknown") return known
    const asked = now?.answers.get(keyOf(question))
    return asked && asked !== "asking" ? asked : "unknown"
  }
  // Whether it is not determined by the rules.
  const undecided = (question: AccessQuestion) =>
    rules !== null && answerOf(rules, question) === "unknown"

  const check = async (questions: readonly AccessQuestion[]) => {
    const put = (
      answers: [string, AccessAnswer | "asking"][],
      error: string | null,
    ) =>
      setHeld((before) => {
        const kept = before.slot === slot ? before : null
        return {
          slot,
          answers: new Map([...(kept?.answers ?? []), ...answers]),
          error: error ?? kept?.error ?? "",
        }
      })
    put(
      questions.map((question) => [keyOf(question), "asking"]),
      "",
    )
    let error: string | null = null
    const results = await settleLimited(
      questions.map((question) => async (): Promise<[string, AccessAnswer]> => {
        try {
          const outcome = await api.reviewAccess(connectionId, question)
          if (outcome.kind === "read") {
            error ??= outcome.evaluationError || null
            return [keyOf(question), decisionAnswer(outcome)]
          }
          error ??= outcome.error
        } catch (cause) {
          error ??= errorMessage(cause)
        }
        return [keyOf(question), "unknown"]
      }),
    )
    // Answers arriving after the scope changed or after a re-read are not used.
    if (latest.current !== slot) return
    put(
      results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      ),
      error,
    )
  }

  return {
    ready: rules !== null,
    loading: own.loading,
    readAt: own.readAt,
    // Reason the rules could not be read, and that the rules are not complete.
    error: own.error,
    incomplete: rules?.incomplete ?? false,
    checkError: now?.error ?? "",
    answer,
    undecided,
    // Whether it was asked or is being asked.
    asked: (question: AccessQuestion) => now?.answers.get(keyOf(question)),
    check: (questions: readonly AccessQuestion[]) => void check(questions),
    refresh: own.refresh,
  }
}

type ScopeAccess = ReturnType<typeof useScopeAccess>

const rowsOf = (
  kinds: readonly ResourceKind[],
  { answer, undecided, asked }: ScopeAccess,
  namespace: string | null,
): AccessRow[] =>
  kinds.map((kind) => {
    const questions = KIND_VERBS.map((verb) =>
      questionOf(kind, { verb }, namespace),
    )
    return {
      key: kindKey(kind),
      label: kind.label,
      group: kind.group,
      answers: Object.fromEntries(
        questions.map((question) => [question.verb, answer(question)]),
      ) as AccessRow["answers"],
      undecided: questions.filter(undecided),
      asking: questions.some((question) => asked(question) === "asking"),
    }
  })

// Tool pane "My Access". What the user can do in the chosen namespace and on cluster-wide kinds.
export function useMyAccess(
  api: Pick<ClusterApi, "ownRules" | "reviewAccess">,
  connectionId: string,
  {
    kinds,
    version,
    initialNamespace,
    active,
    reconnects,
  }: {
    kinds: readonly ResourceKind[]
    version: ServerVersion | null
    initialNamespace: string | null
    active: boolean
    reconnects: number
  },
) {
  // null means all namespaces (decided only by rules that apply cluster-wide).
  const [namespace, setNamespace] = useState(initialNamespace)
  const [clusterOpen, setClusterOpen] = useState(false)
  const reading = { active, reconnects }
  const inside = useScopeAccess(
    api,
    connectionId,
    { namespace, open: true },
    reading,
  )
  const whole = useScopeAccess(
    api,
    connectionId,
    { namespace: null, open: clusterOpen && namespace !== null },
    reading,
  )
  // If all namespaces is selected, the rules are the same, so they are not re-read.
  const cluster = namespace === null ? inside : whole

  const podQuestion = (need: AccessNeed) =>
    questionOf(POD_KIND, need, namespace)
  // Questions asking about the permissions an operation needs. Includes the create required by some
  // versions.
  const questionsOf = (needs: readonly AccessNeed[]) =>
    needs.flatMap((need) => {
      const create = createNeed(need, version)
      return [need, ...(create ? [create] : [])].map(podQuestion)
    })
  const pods = POD_ACTIONS.map(({ id, needs }): PodActionRow => {
    const wanted: readonly AccessNeed[] = needs
    const answer = connectAnswer(wanted, version, (need) =>
      inside.answer(podQuestion(need)),
    )
    return {
      id,
      answer,
      // Does not show it as undetermined even in the single render before the effect below asks.
      asking:
        answer === "unknown" &&
        questionsOf(wanted).some(
          (question) =>
            inside.undecided(question) &&
            [undefined, "asking"].includes(inside.asked(question)),
        ),
      needs: wanted
        .map((need) => {
          const create = createNeed(need, version)
          return `${need.verb}${create ? " and create" : ""} ${accessResource(podQuestion(need))}`
        })
        .join(", "),
      note: createNote(wanted, version, (need) =>
        inside.answer(podQuestion(need)),
      ),
    }
  })
  // Pod operations need different permissions per row, so the undetermined ones are asked when
  // opened.
  const openPods = POD_ACTIONS.flatMap(({ needs }) =>
    questionsOf(needs),
  ).filter(
    (question, at, all) =>
      inside.undecided(question) &&
      inside.asked(question) === undefined &&
      all.findIndex((other) => keyOf(other) === keyOf(question)) === at,
  )
  const wanted = JSON.stringify(openPods)
  // biome-ignore lint/correctness/useExhaustiveDependencies: asks only once when what to ask changes
  useEffect(() => {
    if (active && !inside.loading && openPods.length > 0) inside.check(openPods)
  }, [active, inside.loading, wanted])

  return {
    namespace,
    setNamespace,
    inside,
    pods,
    rows: rowsOf(
      kinds.filter(({ namespaced }) => namespaced),
      inside,
      namespace,
    ),
    cluster: {
      ...cluster,
      open: clusterOpen,
      setOpen: setClusterOpen,
      rows: rowsOf(
        kinds.filter(({ namespaced }) => !namespaced),
        cluster,
        null,
      ),
    },
    refresh: () => {
      inside.refresh()
      if (whole.ready) whole.refresh()
    },
  }
}

export type MyAccess = ReturnType<typeof useMyAccess>
