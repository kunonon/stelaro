import { useEffect, useMemo, useRef, useState } from "react"
import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import { managerNotes } from "@/adapter/in/hooks/useManagedBy"
import { useObjectChange } from "@/adapter/in/hooks/useObjectChange"
import { useRead } from "@/adapter/in/hooks/useRead"
import { changeQuestion } from "@/domain/change-question"
import { resourceVersionOf, uidOf } from "@/domain/overview"
import {
  isResizeChanged,
  isResizeStale,
  type ResizeContainer,
  type ResizeEdits,
  type ResizeKey,
  type ResizeNote,
  type ResizeProblem,
  type ResizeState,
  resizeBlocker,
  resizeChange,
  resizeContainers,
  resizeLine,
  resizeNotes,
  resizeNotice,
  resizeProblems,
  resizeState,
} from "@/domain/pod-resize"
import { isSameKind, POD_KIND } from "@/domain/resource"
import type { PodCpuMemoryUsage } from "@/domain/usage"

const REPLACED =
  "This pod was deleted and created again. Go back and refresh to see the new one."
const STALE =
  "The requests or limits of this pod changed after they were read. Press Read again to see the current values."

export interface ResizeWork extends DetailWorkFrame {
  question: string
  // Values read when opened. null until read.
  containers: ResizeContainer[] | null
  inUse: ResizeState["inUse"]
  // Text for when the previous Resize has not progressed.
  notice: string | null
  usage: {
    value: PodCpuMemoryUsage | null
    readAt: number | null
    error: string
  }
  edits: ResizeEdits
  onEdit: (container: string, key: ResizeKey, value: string) => void
  problems: ResizeProblem[]
  // What will happen. Empty if nothing has been changed yet.
  notes: ResizeNote[]
  error: string
  // Whether this cluster lacks pods/resize. false when it could not be checked, with the reason in
  // supportNote.
  unsupported: boolean
  supportNote: string
  // Reason it cannot proceed. null if it can.
  blocked: string | null
  readOnly: boolean
  // Re-reads the current values and usage. Typed characters are kept.
  onReadAgain: () => void
  onCancel: () => void
  onConfirm: () => void
}

// Work screen that changes the requests and limits of one Pod without recreating it. When opened
// and on Read again, reads the object, usage and whether pods/resize exists once each.
export function useResizeWork(context: DetailWorkContext): ResizeWork | null {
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
    onSent,
  } = context
  const isPod = isSameKind(target.kind, POD_KIND)
  const isOpen = isPod && context.open === "resize"
  const uid = uidOf(object)
  const { change, read, send } = useObjectChange(context)
  const [edits, setEdits] = useState<ResizeEdits>({})
  const openId = useRef(context.open)
  useEffect(() => {
    openId.current = context.open
  })
  const namespace = target.namespace ?? ""
  // round is a number advanced on each opening. Even while refreshing is paused, reads the current
  // values on reopening.
  const [opening, setOpening] = useState({ isOpen, round: 0 })
  if (opening.isOpen !== isOpen)
    setOpening({ isOpen, round: opening.round + (isOpen ? 1 : 0) })
  const key = JSON.stringify([connectionId, uid, opening.round])

  const pinned = useRead(
    isOpen ? () => api.readObject(connectionId, target) : null,
    { key, every: "open", active },
  )
  const usage = useRead(
    isOpen
      ? async () => {
          const value = await api.podResourceUsage(
            connectionId,
            namespace,
            target.name,
          )
          return { kind: "read" as const, readAt: Date.now(), usage: value }
        }
      : null,
    { key, every: "open", active },
  )
  // The list of kinds has no subresources, so it is checked separately.
  const support = useRead(
    isOpen
      ? async () => ({
          kind: "read" as const,
          readAt: Date.now(),
          supported: await api.hasSubresource(
            connectionId,
            "v1",
            "pods/resize",
          ),
        })
      : null,
    { key: connectionId, every: "open", active },
  )
  // While re-reading, and when the re-read failed, what was read before must not be used.
  const settled = pinned.loading || pinned.error ? null : pinned.value
  const gone = settled !== null && uidOf(settled.object) !== uid
  const pod = gone ? null : (settled?.object ?? null)
  const memoryUsed = useMemo(
    () =>
      new Map(
        (usage.value?.usage.containers ?? []).flatMap(({ name, memory }) =>
          memory === null ? [] : [[name, memory] as const],
        ),
      ),
    [usage.value],
  )
  if (!isPod) return null

  const discard = () => setEdits({})
  const changed = pod !== null && isResizeChanged(pod, edits)
  const problems = pod === null ? [] : resizeProblems(pod, edits)
  const unsupported = support.value?.supported === false
  const blocked = unsaved
    ? "Save or revert your changes first"
    : change.sending
      ? "The resize is being sent"
      : pod === null
        ? gone
          ? REPLACED
          : pinned.error
            ? "The current values could not be read"
            : "Reading the current values"
        : (resizeBlocker(pod) ??
          (support.loading
            ? "Checking whether this cluster can resize pods"
            : !changed
              ? "Change a value first"
              : problems.length > 0
                ? "Correct the values first"
                : null))

  const { line, sending, checkAgain, dismiss } = change
  return {
    title: `Resize ${target.name}`,
    dirty: Object.values(edits).some((typed) =>
      Object.values(typed).some((value) => value !== undefined),
    ),
    discard,
    result: line && {
      ...line,
      ...(checkAgain && { onCheckAgain: checkAgain }),
      ...(!sending && { onDismiss: dismiss }),
    },
    pending: sending
      ? "The resize is still being sent, and its result will not be shown here if you leave."
      : null,
    question: changeQuestion({
      action: "Resize",
      kind: "pod",
      name: target.name,
      namespace: target.namespace,
      connection: connectionName,
    }),
    containers: pod === null ? null : resizeContainers(pod),
    inUse: resizeState(pod).inUse,
    notice: resizeNotice(pod),
    usage: {
      value: usage.value?.usage ?? null,
      readAt: usage.readAt,
      error: brief(usage.error || (usage.value?.usage.usageError ?? "")),
    },
    edits,
    onEdit: (container, key, value) =>
      setEdits((now) => {
        // Restoring the original characters is treated the same as not touching it.
        const given = resizeContainers(pod).find(
          ({ name }) => name === container,
        )?.values[key]
        const { [key]: _, ...rest } = now[container] ?? {}
        return {
          ...now,
          [container]: value === given ? rest : { ...rest, [key]: value },
        }
      }),
    problems,
    notes:
      pod !== null && changed && problems.length === 0
        ? [
            ...resizeNotes(pod, edits, memoryUsed),
            ...managerNotes(managedBy).map((text) => ({ text })),
          ]
        : [],
    error: gone
      ? REPLACED
      : pinned.error &&
        `Could not read the current values: ${brief(pinned.error)}`,
    unsupported,
    supportNote: support.error
      ? `Could not check whether this cluster can resize pods: ${brief(support.error)}. You can still send the change.`
      : "",
    blocked,
    readOnly,
    onReadAgain: () => {
      dismiss()
      pinned.refresh()
      usage.refresh()
      if (support.error) support.refresh()
    },
    onCancel: () => {
      discard()
      closeWork()
    },
    onConfirm: () => {
      if (blocked || pod === null) return
      onSent("resize")
      const sent = edits
      send(
        { doing: `Resizing ${target.name}`, done: "Resized" },
        // Does not send if changed from the shown value. That it has not changed since the checked
        // version is verified by the API server in the same request.
        async () => {
          const found = await read()
          if ("gone" in found) return Promise.reject(found.gone)
          if (isResizeStale(pod, found.object, sent))
            return Promise.reject(STALE)
          return api.changeObject(
            connectionId,
            {
              ...target,
              uid,
              resourceVersion: resourceVersionOf(found.object),
            },
            resizeChange(pod, sent),
          )
        },
        (now) => resizeLine(now, pod, sent),
        undefined,
        () => {
          discard()
          // If the user moved to another work screen while sending, that one is not closed.
          if (openId.current === "resize") closeWork()
        },
      )
    },
  }
}
