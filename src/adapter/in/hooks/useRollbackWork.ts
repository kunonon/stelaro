import { useEffect, useMemo, useRef, useState } from "react"
import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import { managerNotes } from "@/adapter/in/hooks/useManagedBy"
import { useObjectChange } from "@/adapter/in/hooks/useObjectChange"
import { useRead } from "@/adapter/in/hooks/useRead"
import { checkReferences } from "@/adapter/in/hooks/useReferences"
import { changeQuestion } from "@/domain/change-question"
import { record } from "@/domain/json"
import { uidOf } from "@/domain/overview"
import {
  apiVersionOf,
  CONTROLLER_REVISION_KIND,
  REPLICA_SET_KIND,
} from "@/domain/resource"
import { revisionTexts, templateChanges } from "@/domain/revision-diff"
import {
  REFERENCE_SCOPE,
  rollbackBlocker,
  rollbackChangedText,
  rollbackLine,
  rollbackNotes,
  rolledBack,
} from "@/domain/rollback"
import { type Revision, rolloutKindOf } from "@/domain/rollout"
import { isPaused } from "@/domain/workload-change"
import type { ReadOutcome } from "@/port/cluster-api"

export type RollbackReferences = Awaited<ReturnType<typeof checkReferences>>

const REPLACED =
  "This resource was deleted and created again. Go back and refresh to see the new one."

export interface RollbackWork extends DetailWorkFrame {
  // Opens the screen to roll back to that revision.
  open: (revision: Revision) => void
  // The selected revision. null if not open.
  preview: RollbackPreview | null
}

export interface RollbackPreview {
  label: string
  question: string
  // Contents pinned at opening. null until read.
  content: {
    notes: string[]
    // Diff body (left is now, right is after rollback). Secret-looking values are masked.
    before: string
    after: string
    changes: number
  } | null
  // Reason the current object or revision cannot be read or had disappeared. Empty if none.
  error: string
  references: {
    lines: RollbackReferences | null
    error: string
    scope: string
  }
  confirm: string
  // Reason it cannot proceed. null if it can.
  blocked: string | null
  readOnly: boolean
  // Re-reads the current object and revisions and pins again.
  onReadAgain: () => void
  onCancel: () => void
  onConfirm: () => void
}

const templateOf = (object: unknown, path: "spec" | "data") =>
  path === "spec"
    ? record(record(object).spec).template
    : record(record(record(object).data).spec).template

// Work screen for rolling back to a previous revision's template. Re-reads the object and revisions
// when opened, pins and shows those two templates, and uses the same ones for matching on confirm.
// Rust reads the value to write from the original revision, so the masked body here is not sent.
export function useRollbackWork(
  context: DetailWorkContext,
): RollbackWork | null {
  const {
    api,
    connectionId,
    connectionName,
    target,
    object,
    active,
    readOnly,
    unsaved,
    managedBy,
    brief,
    closeWork,
    openWork,
    onSent,
  } = context
  const kind = rolloutKindOf({
    apiVersion: apiVersionOf(target.kind),
    kind: target.kind.kind,
  })
  const uid = uidOf(object)
  const { change, send } = useObjectChange(context)
  // The selected revision. round is a number advanced on every open, so reopening the same revision
  // re-reads.
  const rounds = useRef(0)
  const [chosen, setChosen] = useState<{
    revision: Revision
    round: number
  } | null>(null)
  const openId = useRef(context.open)
  useEffect(() => {
    openId.current = context.open
  })
  const namespace = target.namespace ?? ""
  const path = kind === "Deployment" ? "spec" : "data"

  const pinned = useRead(
    chosen
      ? async (): Promise<
          ReadOutcome<{
            // Recreation or revision disappearance. Not a read failure, so kept apart from
            // failures.
            gone: string | null
            workload: unknown
            revision: unknown
          }>
        > => {
          const [workload, revision] = await Promise.all([
            api.readObject(connectionId, target),
            api.readObject(connectionId, {
              kind:
                kind === "Deployment"
                  ? REPLICA_SET_KIND
                  : CONTROLLER_REVISION_KIND,
              namespace: target.namespace,
              name: chosen.revision.name,
            }),
          ])
          if (workload.kind === "refused") return workload
          if (revision.kind === "refused") return revision
          const gone =
            uidOf(workload.object) !== uid
              ? REPLACED
              : uidOf(revision.object) !== chosen.revision.uid
                ? `Revision ${chosen.revision.label} no longer exists.`
                : null
          return {
            kind: "read",
            readAt: workload.readAt,
            gone,
            workload: workload.object,
            revision: revision.object,
          }
        }
      : null,
    {
      key: JSON.stringify([connectionId, uid, chosen?.round]),
      every: "open",
      active,
    },
  )
  // While re-reading and when the re-read failed, previously pinned contents are not allowed to be
  // used.
  const settled = pinned.loading || pinned.error ? null : pinned.value
  const gone = settled?.gone ?? null
  const shown = gone ? null : settled
  const templates = useMemo(
    () =>
      shown && {
        workload: shown.workload,
        current: templateOf(shown.workload, "spec"),
        revision: templateOf(shown.revision, path),
      },
    [shown, path],
  )
  const references = useRead(
    templates
      ? async () => ({
          kind: "read" as const,
          readAt: Date.now(),
          lines: await checkReferences(
            api,
            connectionId,
            namespace,
            rolledBack(templates.workload, templates.revision),
          ),
        })
      : null,
    {
      key: JSON.stringify([
        connectionId,
        uid,
        chosen?.round,
        shown && pinned.readAt,
      ]),
      every: "open",
      active,
    },
  )
  const content = useMemo(() => {
    if (!templates) return null
    const { workload, current, revision } = templates
    const [before, after] = revisionTexts(current, revision)
    return {
      notes: rollbackNotes(workload, revision),
      before,
      after,
      changes: templateChanges(current, revision).length,
    }
  }, [templates])
  if (kind === null) return null

  const close = () => {
    setChosen(null)
    closeWork()
  }
  // If moved to another work screen or another revision's confirmation while sending, that one is
  // not closed.
  const closeSent = (round: number) => {
    if (openId.current === "rollback" && rounds.current === round) close()
  }
  const previewOf = ({
    revision,
    round,
  }: {
    revision: Revision
    round: number
  }): RollbackPreview => {
    const { label } = revision
    const paused = isPaused(templates?.workload)
    const action = paused ? "Resume and roll back" : "Roll back"
    const confirm = `${action} to revision ${label}`
    const blocked = unsaved
      ? "Save or revert your changes first"
      : change.sending
        ? "The rollback is being sent"
        : templates === null
          ? gone
            ? gone
            : pinned.error
              ? "The current state could not be read"
              : "Reading the current state"
          : rollbackBlocker(templates.workload, templates.revision, label)
    return {
      label,
      question: changeQuestion({
        action,
        kind: kind.toLowerCase(),
        // The revision is placed right after the name. After the connection target, it would read
        // like a destination.
        name: `${target.name} to revision ${label}`,
        namespace: target.namespace,
        connection: connectionName,
      }),
      content: content && {
        ...content,
        notes: [...content.notes, ...managerNotes(managedBy)],
      },
      error:
        gone ??
        (pinned.error &&
          `Could not read the current state: ${brief(pinned.error)}`),
      references: {
        lines: references.loading ? null : (references.value?.lines ?? null),
        error: brief(references.error),
        scope: REFERENCE_SCOPE,
      },
      confirm,
      blocked,
      readOnly,
      onReadAgain: () => {
        change.dismiss()
        pinned.refresh()
      },
      onCancel: close,
      onConfirm: () => {
        if (blocked || !templates) return
        const { workload, current, revision: seen } = templates
        onSent("rollback")
        send(
          {
            doing: `Rolling back to revision ${label}`,
            done: `Rolled back to revision ${label}`,
          },
          () =>
            api.rollBack(
              connectionId,
              { ...target, uid },
              {
                revision: { name: revision.name, uid: revision.uid },
                seen: { current, revision: seen },
                resume: paused,
              },
            ),
          // Compared against the status at the moment of sending. It may have expired after the
          // screen was opened.
          (now, sent) => rollbackLine(now, sent ?? workload, label),
          (now) => rollbackChangedText(now, workload),
          () => closeSent(round),
        )
      },
    }
  }
  const { line, sending, checkAgain, dismiss } = change
  return {
    title: chosen
      ? `Roll back to revision ${chosen.revision.label}`
      : "Roll back",
    dirty: false,
    discard: () => setChosen(null),
    result: line && {
      ...line,
      ...(checkAgain && { onCheckAgain: checkAgain }),
      ...(!sending && { onDismiss: dismiss }),
    },
    pending: sending
      ? "The rollback is still being sent, and its result will not be shown here if you leave."
      : null,
    open: (revision) =>
      openWork("rollback", () =>
        setChosen({ revision, round: ++rounds.current }),
      ),
    preview: chosen && previewOf(chosen),
  }
}
