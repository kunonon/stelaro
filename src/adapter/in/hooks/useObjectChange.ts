import { useEffect, useRef } from "react"
import { type SentChange, useChange } from "@/adapter/in/hooks/useChange"
import {
  type ChangeOutcome,
  isOngoing,
  mayHaveApplied,
  REPLACED_TEXT,
  type ResultLine,
} from "@/domain/change"
import { uidOf } from "@/domain/overview"
import type { ResourceRef } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

export const REPLACED = `${REPLACED_TEXT}. Refresh to see the new one`
// Recreated after the sent change went through. It reached the previous object.
const REPLACED_AFTER =
  "The change was sent, but this resource was then deleted and created again. Refresh to see the new one"

// Changes the open resource and watches it through. The action hooks (header, sections) and the
// work screen hooks each hold one.
export function useObjectChange(context: {
  api: Pick<ClusterApi, "readObject">
  connectionId: string
  target: ResourceRef
  object: unknown
  // This resource was changed. Re-reads the object and the shown screen.
  onChanged: () => void
  // The newest object read while watching.
  onRead: (object: unknown) => void
}) {
  const { api, connectionId, target, object } = context
  const uid = uidOf(object)
  const change = useChange(`${connectionId}/${uid}`)
  // Processing after sending uses the function as of confirmation to the end. Reads the latest
  // values so as not to discard edits started after sending.
  const latest = useRef(context)
  useEffect(() => {
    latest.current = context
  })

  // Reads the current object. replaced is the text for when it was recreated.
  const read = async (
    replaced = REPLACED,
  ): Promise<{ gone: string } | { object: unknown }> => {
    const outcome = await api.readObject(connectionId, target)
    if (outcome.kind === "refused")
      return outcome.code === 404
        ? { gone: `${target.name} no longer exists` }
        : Promise.reject(outcome.error)
    return uidOf(outcome.object) === uid
      ? { object: outcome.object }
      : { gone: replaced }
  }

  // Sends a change and watches it until it finishes. When finished, re-reads once more (to reflect
  // the final state in the list and Pods). sent of judge is the object returned in the change
  // response (with the status at the moment of sending). null if the response has no object.
  // changedText writes, when rejected because a verified value changed, what changed from the
  // current state. removed is the row for when disappearing or becoming a different object is the
  // end of this change.
  const send = (
    request: Pick<SentChange, "doing" | "done">,
    apply: () => Promise<ChangeOutcome>,
    judge: (object: unknown, sent: unknown) => ResultLine,
    changedText: (object: unknown) => string | null = () => null,
    onDone: () => void = () => {},
    removed: ResultLine | null = null,
  ) => {
    let sent: unknown = null
    void change.run({
      ...request,
      send: async () => {
        const outcome = await apply()
        if (outcome.kind === "done") sent = outcome.object
        // When it is unknown whether it went through, and when rejected because a value changed,
        // shows the current state. When it was recreated, does not re-read (switching to a
        // different object would remove the rejection reason).
        if (
          outcome.kind === "unanswered" ||
          (outcome.kind === "rejected" &&
            !outcome.replaced &&
            (outcome.changed || mayHaveApplied(outcome.code)))
        )
          latest.current.onChanged()
        return outcome
      },
      explain: async ({ changed, replaced }) => {
        if (!changed || replaced) return null
        try {
          const found = await read()
          const text = "gone" in found ? found.gone : changedText(found.object)
          return text === null ? null : { tone: "failed", text }
        } catch {
          return null
        }
      },
      onDone: () => {
        latest.current.onChanged()
        onDone()
      },
      progress: async () => {
        const found = await read(REPLACED_AFTER)
        if ("gone" in found) {
          if (!removed) return { tone: "note", text: found.gone } as const
          latest.current.onChanged()
          return removed
        }
        const line = judge(found.object, sent)
        latest.current.onRead(found.object)
        if (!isOngoing(line)) latest.current.onChanged()
        return line
      },
    })
  }
  return { change, read, send }
}
