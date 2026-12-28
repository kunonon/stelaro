import { useEffect, useRef, useState } from "react"
import { EVIDENCE } from "@/adapter/in/hooks/record-actions"
import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import { usePodDeletion } from "@/adapter/in/hooks/usePodDeletion"
import { usePodRemoval } from "@/adapter/in/hooks/usePodRemoval"
import { SENDING } from "@/domain/change"
import { changeQuestion } from "@/domain/change-question"
import { uidOf } from "@/domain/overview"
import { foldNotes, isStatefulPod } from "@/domain/pod-removal"
import { isSameKind, POD_KIND } from "@/domain/resource"

const ACTIONS = [
  { kind: "delete", label: "Delete", confirm: "Delete pod" },
  { kind: "kill", label: "Kill", confirm: "Kill pod" },
] as const

// Number of lines shown under the question.
const NOTE_LINES = 4

const killText = (pod: unknown) =>
  `The pod is removed at once without waiting for its containers to stop.${
    isStatefulPod(pod)
      ? " Two pods with the same name may run for a while."
      : ""
  }`

// Actions that delete a Pod (Delete and Kill). Once deleted, the pane closes or returns to the
// previous resource without asking, so what will be lost is said up front in the question. It stays
// open if work the question did not name was started while deleting.
export function usePodActions(context: DetailActionContext): DetailAction[] {
  const {
    api,
    connectionId,
    connectionName,
    target,
    object,
    readError,
    lossNote,
    busy,
    editing,
    losesWork,
    openWork,
  } = context
  // Also holds the uid as of asking. If a re-read while asking replaces it with a different Pod,
  // withdraws the question.
  const [asking, setAsking] = useState<{
    kind: "delete" | "kill"
    uid: string
  } | null>(null)
  const [dismissed, setDismissed] = useState(false)
  // What was deleted while the pane stayed open.
  const [deleted, setDeleted] = useState<typeof asking>(null)
  const latest = useRef(context)
  useEffect(() => {
    latest.current = context
  })
  // Passes the uid of the Pod the pane read, so that a different Pod recreated under the same name
  // is not deleted. Cannot delete until the uid is known.
  const uid = uidOf(object)
  const deletion = usePodDeletion(
    api,
    connectionId,
    target.namespace ?? "",
    target.name,
    uid,
    // Called as of the render in which the question was confirmed, so asking, editing and losesWork
    // are from then. Compared with now, they tell what was started meanwhile.
    () => {
      const now = latest.current
      if ((editing || !now.editing) && (losesWork || !now.losesWork))
        return now.onDeleted()
      setDeleted(asking)
      now.onChanged()
    },
  )
  const isPod = isSameKind(target.kind, POD_KIND)
  const removal = usePodRemoval(
    context,
    isPod && asking !== null && asking.uid === uid,
  )
  if (!isPod) return []
  return ACTIONS.map(({ kind, label, confirm }) => ({
    id: kind,
    label,
    group: "remove",
    primary: true,
    changes: true,
    needs: { verb: "delete" },
    icon: kind,
    disabled:
      deletion.pending !== null
        ? "The pod is being deleted"
        : busy
          ? SENDING
          : uid
            ? null
            : readError
              ? "This pod could not be read"
              : "This pod has not been read yet",
    pending:
      deletion.pending === kind
        ? "The pod is still being deleted, and the result will not be shown here if you leave."
        : null,
    select: () => setAsking({ kind, uid }),
    question:
      asking?.kind === kind && asking.uid === uid
        ? {
            question: `${changeQuestion({
              action: label,
              kind: "pod",
              name: target.name,
              namespace: target.namespace,
              connection: connectionName,
            })}${lossNote}`,
            // Can be confirmed without waiting for reading to finish. Adds only the applicable
            // lines from what has been read.
            notes: foldNotes(
              [
                [
                  removal.recreation,
                  ...(kind === "kill" ? [killText(object)] : []),
                ].join(" "),
                ...(removal.checking
                  ? ["Checking what this affects…"]
                  : removal.notes),
              ],
              NOTE_LINES,
            ),
            cancel: "Cancel",
            // Once deleted, nothing but events can be read. Without making the user wait, just
            // points out up front that evidence can be saved.
            aside: {
              label: "Save evidence…",
              onSelect: () => {
                setAsking(null)
                openWork(EVIDENCE)
              },
            },
            // Makes it distinguishable from the header buttons by name.
            confirm,
            onConfirm: () => {
              setAsking(null)
              setDismissed(false)
              setDeleted(null)
              void deletion.remove(kind === "kill")
            },
            onCancel: () => setAsking(null),
          }
        : null,
    // There is one failure row, regardless of how it was deleted. The done row belongs to the
    // action pressed, so that it comes before the row that says the Pod is gone (paneResult).
    result:
      deleted?.kind === kind && deleted.uid === uid
        ? {
            tone: "done",
            // The Pod may still be terminating. That it is gone comes from paneResult.
            text: "Deletion accepted",
            removed: true,
            onDismiss: () => setDeleted(null),
          }
        : kind === "delete" && deletion.failure && !dismissed
          ? { ...deletion.failure, onDismiss: () => setDismissed(true) }
          : null,
  }))
}
