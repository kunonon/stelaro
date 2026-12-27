import { useMemo, useState } from "react"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { everywhere, gapNotes, readRbac } from "@/adapter/in/hooks/useRbac"
import { useRead } from "@/adapter/in/hooks/useRead"
import { type AccessAnswer, decisionAnswer } from "@/domain/access"
import { errorMessage } from "@/domain/error-text"
import { parseForbidden } from "@/domain/forbidden"
import { nearestRules, reviewSubject, unresolvedOf } from "@/domain/rbac"
import { roleRequest } from "@/domain/role-request"

// Number of near rules to show at once.
const NEAREST = 5

const UNKNOWN_GROUPS =
  "Groups of this user are not known, and a group may allow it."

// The work screen "Explain a Forbidden message". message is the text selected in the logs when it
// was opened (a new value each time it opens). Reads once, when clicked, only for text that could
// be parsed.
export function useForbiddenWork(
  {
    api,
    connectionId,
    active,
    brief,
    openRelated,
    reconnects,
  }: Pick<
    DetailContext,
    "api" | "connectionId" | "active" | "brief" | "openRelated" | "reconnects"
  >,
  server: string,
  message: { text: string } | null,
) {
  const [opened, setOpened] = useState(message)
  const [text, setText] = useState(message?.text ?? "")
  // The text being investigated.
  const [asked, setAsked] = useState(message?.text ?? "")
  if (message !== opened) {
    setOpened(message)
    setText(message?.text ?? "")
    setAsked(message?.text ?? "")
  }
  const parsed = useMemo(() => parseForbidden(asked), [asked])
  const read = useRead(
    message && parsed
      ? async () => {
          const { subject, question } = parsed
          const { user, groups, whole } = reviewSubject(subject)
          const decide = async (): Promise<{
            answer: AccessAnswer
            reason: string
          }> => {
            try {
              const outcome = await api.reviewAccess(connectionId, question, {
                user,
                groups,
              })
              if (outcome.kind === "refused")
                return { answer: "unknown", reason: outcome.error }
              const answer = decisionAnswer(outcome)
              return answer === "denied" && !whole
                ? { answer: "unknown", reason: UNKNOWN_GROUPS }
                : { answer, reason: outcome.evaluationError }
            } catch (cause) {
              return { answer: "unknown", reason: errorMessage(cause) }
            }
          }
          const [decision, { rbac, gaps }] = await Promise.all([
            decide(),
            // Also looks at Bindings in other namespaces. If it cannot read them all, reads only
            // the namespace in the message. This is a read the user clicked, so it does not use
            // remembered refusals.
            readRbac(
              api,
              connectionId,
              sendAlways,
              everywhere(question.namespace),
            ),
          ])
          const near = nearestRules(rbac, subject, question)
          return {
            kind: "read" as const,
            readAt: Date.now(),
            decision,
            gaps,
            near: near.slice(0, NEAREST),
            more: Math.max(0, near.length - NEAREST),
            unresolved: unresolvedOf(rbac, subject),
          }
        }
      : null,
    {
      key: JSON.stringify([connectionId, parsed]),
      every: "open",
      active,
      reloads: reconnects,
    },
  )
  const review = read.value
  return (
    message && {
      title: "Explain a Forbidden message",
      // Pasted text can be pasted again at any time, so it does not ask.
      dirty: false,
      discard: () => {},
      text,
      onTextChange: setText,
      onExplain: () => {
        if (text === asked) read.refresh()
        else setAsked(text)
      },
      // Whether the investigated text could not be parsed.
      unreadable: asked.trim() !== "" && parsed === null,
      parsed,
      loading: read.loading,
      review: review && {
        ...review,
        gaps: gapNotes(review.gaps, brief),
        decision: {
          ...review.decision,
          reason: brief(review.decision.reason),
        },
      },
      // If it is allowed now, there is nothing to add.
      yaml:
        parsed && review && review.decision.answer !== "allowed"
          ? roleRequest([parsed.question], parsed.subject, server)
          : null,
      openRelated,
    }
  )
}

export type ForbiddenWork = NonNullable<ReturnType<typeof useForbiddenWork>>
