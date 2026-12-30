import { useEffect, useRef, useState } from "react"
import { objectReader, shownCheck } from "@/adapter/in/hooks/object-reader"
import { readVolume } from "@/adapter/in/hooks/storage-reads"
import { useChange } from "@/adapter/in/hooks/useChange"
import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import { managerNotes } from "@/adapter/in/hooks/useManagedBy"
import { useRead } from "@/adapter/in/hooks/useRead"
import { type ResultLine, SENDING } from "@/domain/change"
import { changeQuestion } from "@/domain/change-question"
import {
  deletionBlocker,
  deletionNotes,
  deletionOf,
  isDeleting,
  needsTypedName,
  terminatingText,
} from "@/domain/deletion"
import { record, text } from "@/domain/json"
import { uidOf } from "@/domain/overview"
import {
  isSameKind,
  PERSISTENT_VOLUME_CLAIM_KIND,
  POD_KIND,
} from "@/domain/resource"

// Deletion of all kinds except Pod. Once gone, the pane closes or returns to the previous resource.
// If it remains due to a finalizer and so on, the pane stays open and watches until it is gone,
// then closes the same way if no work was started meanwhile.
export function useDeleteAction(context: DetailActionContext): DetailAction[] {
  const {
    api,
    connectionId,
    connectionName,
    target,
    object,
    kinds,
    readError,
    lossNote,
    managedBy,
    editing,
    readOnly,
    active,
    busy,
    brief,
  } = context
  const { kind } = target
  const uid = uidOf(object)
  const change = useChange(`${connectionId}/${uid}`)
  // The uid at the time of asking, and the typed name
  const [asking, setAsking] = useState<{ uid: string; typed: string } | null>(
    null,
  )
  // Moving to another resource after sending unmounts this whole component. After unmounting, do
  // not close a pane opened later.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const latest = useRef({ context, uid })
  useEffect(() => {
    latest.current = { context, uid }
  })
  // Stop asking if editing started, it can no longer be changed, or it was replaced by something
  // else
  const withdrawn = editing || readOnly
  // biome-ignore lint/correctness/useExhaustiveDependencies: cancel only once when the condition changes
  useEffect(() => setAsking(null), [withdrawn, uid])

  const isClaim = isSameKind(kind, PERSISTENT_VOLUME_CLAIM_KIND)
  const volumeName = isClaim ? text(record(record(object).spec).volumeName) : ""
  const read = useRead(
    asking && volumeName
      ? async () => ({
          kind: "read" as const,
          readAt: Date.now(),
          check: await readVolume(objectReader(context), volumeName),
        })
      : null,
    {
      key: JSON.stringify([connectionId, uid, volumeName]),
      every: "open",
      active,
    },
  )
  if (isSameKind(kind, POD_KIND)) return []

  const send = () => {
    setAsking(null)
    // The question already named what would be lost at this point.
    const lostBefore = context.losesWork
    let first = true
    void change.run({
      doing: `Deleting ${target.name}`,
      done: "Deleted",
      send: () =>
        api.deleteObject(connectionId, { ...target, uid }, deletionOf()),
      progress: async (): Promise<ResultLine> => {
        const wasFirst = first
        first = false
        const outcome = await api.readObject(connectionId, target)
        if (outcome.kind === "refused" && outcome.code !== 404)
          return Promise.reject(outcome.error)
        const here = mounted.current && latest.current.uid === uid
        const { context } = latest.current
        const gone = outcome.kind === "refused" || uidOf(outcome.object) !== uid
        if (!gone) {
          if (here) context.onRead(outcome.object)
          // Show the being-deleted state in the list too
          if (here && wasFirst) context.onChanged()
          return {
            tone: "progress",
            text: terminatingText(kind, outcome.object),
          }
        }
        if (here) {
          // Do not clear away, without asking, edits started after sending or work started while
          // waiting (terminals, work screens and so on)
          if (
            !context.editing &&
            (!context.losesWork || (wasFirst && lostBefore))
          )
            context.onDeleted()
          else context.onChanged()
        }
        return { tone: "done", text: "Deleted" }
      },
    })
  }

  const typedName = needsTypedName(kind)
  const mismatch = typedName && asking?.typed !== target.name
  const listed = kinds.find((other) => isSameKind(other, kind)) ?? kind
  const { line, sending, checkAgain, dismiss } = change
  return [
    {
      id: "delete",
      label: "Delete",
      group: "remove",
      primary: false,
      changes: true,
      needs: { verb: "delete" },
      icon: "delete",
      disabled:
        deletionBlocker(listed) ??
        (editing
          ? "Save or revert your edits first"
          : sending || busy
            ? SENDING
            : !uid
              ? readError
                ? `This ${kind.kind} could not be read`
                : `This ${kind.kind} has not been read yet`
              : isDeleting(object)
                ? "Already being deleted"
                : null),
      pending: sending
        ? "The delete is still being sent, and its result will not be shown here if you leave."
        : null,
      select: () => setAsking({ uid, typed: "" }),
      withdraw: () => setAsking(null),
      question:
        asking?.uid === uid && uid
          ? {
              question: `${changeQuestion({
                action: "Delete",
                kind: kind.kind.toLowerCase(),
                name: target.name,
                namespace: target.namespace,
                connection: connectionName,
              })}${lossNote}`,
              notes: deletionNotes(kind, object, {
                volume: shownCheck(read.value?.check, read.loading, brief),
                managers: managerNotes(managedBy),
              }),
              ...(typedName && {
                input: {
                  kind: "text",
                  label: `Type ${target.name} to confirm`,
                  value: asking.typed,
                  onChange: (typed) => setAsking({ uid, typed }),
                },
                blocked: mismatch ? "The name does not match yet." : null,
              }),
              cancel: "Cancel",
              confirm: `Delete ${kind.kind.toLowerCase()}`,
              onCancel: () => setAsking(null),
              onConfirm: () => {
                if (!mismatch) send()
              },
            }
          : null,
      result:
        line && !asking
          ? {
              ...line,
              ...(checkAgain && { onCheckAgain: checkAgain }),
              ...(!sending && { onDismiss: dismiss }),
            }
          : null,
    },
  ]
}
