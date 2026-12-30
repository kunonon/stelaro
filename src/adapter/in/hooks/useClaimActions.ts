import { useEffect, useRef, useState } from "react"
import type {
  DetailAction,
  DetailActionContext,
  DetailQuestion,
} from "@/adapter/in/hooks/useDetailActions"
import { managerNotes } from "@/adapter/in/hooks/useManagedBy"
import { useObjectChange } from "@/adapter/in/hooks/useObjectChange"
import type { ResultLine } from "@/domain/change"
import { changeQuestion } from "@/domain/change-question"
import {
  expandBlocker,
  expandChange,
  expandNotes,
  expansionLine,
  sizeProblem,
} from "@/domain/claim-expansion"
import { errorText } from "@/domain/error-text"
import { uidOf } from "@/domain/overview"
import { claimOf } from "@/domain/storage"

// PersistentVolumeClaim capacity expansion and snapshot. Both are placed in the Storage section.
// Expansion re-reads the object after the press before asking, and has the API server match the
// read request value and uid.
// The flow is the same as useWorkloadActions.
export function useClaimActions(context: DetailActionContext): DetailAction[] {
  const {
    api,
    connectionId,
    connectionName,
    target,
    object,
    readError,
    managedBy,
    storage,
    editing,
    readOnly,
    openWork,
  } = context
  const uid = uidOf(object)
  const own = useObjectChange(context)
  const { change } = own
  // The object read just before asking, and the typed capacity
  const [asking, setAsking] = useState<{
    object: unknown
    typed: string
  } | null>(null)
  const [checking, setChecking] = useState(false)
  const [note, setNote] = useState<ResultLine | null>(null)
  // The last requested capacity
  const [sentTo, setSentTo] = useState("")
  // A number advanced on every press. Old reads arriving later do not raise a question.
  const round = useRef(0)
  const latest = useRef(context)
  useEffect(() => {
    latest.current = context
  })
  const withdraw = () => {
    round.current += 1
    setChecking(false)
    setAsking(null)
  }
  // Stop asking if editing started, it can no longer be changed, or it was replaced by something
  // else
  const blocked = editing || readOnly
  // biome-ignore lint/correctness/useExhaustiveDependencies: cancel only once when the condition changes
  useEffect(() => {
    withdraw()
    return () => {
      round.current += 1
    }
  }, [blocked, uid])
  // biome-ignore lint/correctness/useExhaustiveDependencies: when replaced by something else, discard the reason it was not sent
  useEffect(() => setNote(null), [uid])
  if (!storage) return []
  const { storageClass, template, templateGap, snapshots } = storage

  const check = async () => {
    const current = ++round.current
    // Following of a previously sent expansion continues. Only hide the row while asking, and
    // restore it on cancel.
    setNote(null)
    setChecking(true)
    let next: typeof asking = null
    let line: ResultLine | null = null
    try {
      const found = await own.read()
      if ("gone" in found) line = { tone: "failed", text: found.gone }
      else {
        const claim = claimOf(found.object)
        const why = expandBlocker(claim, storageClass)
        if (why === null)
          next = { object: found.object, typed: claim.requested }
        else line = { tone: "note", text: why }
        if (current === round.current) latest.current.onRead(found.object)
      }
    } catch (cause) {
      line = {
        tone: "failed",
        text: "Nothing was sent: could not read the current state of this claim",
        detail: errorText(cause),
      }
    }
    if (current !== round.current) return
    setChecking(false)
    setAsking(next)
    setNote(line)
  }

  const send = (before: unknown, to: string) => {
    const from = claimOf(before).requested
    withdraw()
    setSentTo(to)
    const sentAt = Date.now()
    // Whether it was confirmed after sending that no Pod uses it. Not decided by a previously read
    // list.
    const noPods = () => {
      const now = latest.current.storage
      return (
        now?.pods?.length === 0 &&
        now.podsNote === "" &&
        (now.podsReadAt ?? 0) >= sentAt
      )
    }
    own.send(
      { doing: `Expanding to ${to}`, done: `Asked for ${to}` },
      () =>
        api.changeObject(
          connectionId,
          { ...target, uid },
          expandChange(from, to),
        ),
      (object) => expansionLine(object, to, noPods(), before),
      (object) =>
        `Nothing was changed: this claim now asks for ${claimOf(object).requested}, not ${from}`,
    )
  }

  const managers = managerNotes(managedBy)
  const questionOf = (): DetailQuestion | null => {
    if (!asking || uidOf(asking.object) !== uid) return null
    const claim = claimOf(asking.object)
    const typed = asking.typed.trim()
    // StorageClass may finish reading while asking and turn out to disallow it
    const problem =
      expandBlocker(claim, storageClass) ?? sizeProblem(typed, claim)
    return {
      question: changeQuestion({
        action: "Expand",
        kind: "persistentvolumeclaim",
        name: target.name,
        namespace: target.namespace,
        connection: connectionName,
      }),
      notes: [
        ...expandNotes(
          claim,
          storageClass,
          template
            ? `Only this claim changes. The template in StatefulSet ${template.set} still asks for ${template.size || "its own size"}.`
            : templateGap
              ? "Could not check whether a StatefulSet template created this claim."
              : "",
        ),
        ...managers,
      ],
      input: {
        kind: "quantity",
        label: "New size",
        value: asking.typed,
        onChange: (typed) => setAsking({ ...asking, typed }),
      },
      blocked: problem,
      cancel: "Cancel",
      confirm: problem ? "Expand" : `Expand to ${typed}`,
      onCancel: withdraw,
      onConfirm: () => {
        if (!problem) send(asking.object, typed)
      },
    }
  }

  const busy = editing
    ? "Save or revert your edits first"
    : change.sending
      ? "A change is being sent"
      : checking
        ? "Checking the current state"
        : uid
          ? null
          : readError
            ? "This claim could not be read"
            : "This claim has not been read yet"
  // Even after a failure is reported, the controller may retry and expand.
  // If the current object is progressing or expanded, leave no failure row (so as not to contradict
  // the section text).
  const now =
    change.line?.tone === "failed" ? expansionLine(object, sentTo, false) : null
  const line: ResultLine | null = checking
    ? { tone: "progress", text: "Checking the current state…" }
    : (note ??
      (asking
        ? null
        : now?.tone === "done" || now?.tone === "progress"
          ? now
          : change.line))
  return [
    {
      id: "expand",
      label: "Expand",
      group: "change",
      section: "storage",
      primary: false,
      changes: true,
      needs: { verb: "patch" },
      disabled: busy ?? storage.expandBlocker,
      pending: change.sending
        ? "The change is still being sent, and its result will not be shown here if you leave."
        : null,
      question: questionOf(),
      result: line && {
        ...line,
        ...(!checking &&
          !note &&
          change.checkAgain && { onCheckAgain: change.checkAgain }),
        ...(!change.sending &&
          !checking && {
            onDismiss: note ? () => setNote(null) : change.dismiss,
          }),
      },
      withdraw,
      select: () => void check(),
    },
    // Not shown on clusters without the VolumeSnapshot API
    ...(snapshots?.kind
      ? [
          {
            id: "take-snapshot",
            label: "Take snapshot",
            group: "change" as const,
            section: "storage" as const,
            primary: false,
            changes: true,
            needs: { verb: "create", on: snapshots.kind },
            disabled: snapshots.blocker,
            select: () => openWork("snapshot"),
          },
        ]
      : []),
  ]
}
