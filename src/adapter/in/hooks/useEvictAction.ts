import { useEffect, useRef, useState } from "react"
import { objectReader, readListed } from "@/adapter/in/hooks/object-reader"
import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import { useObjectChange } from "@/adapter/in/hooks/useObjectChange"
import { DISRUPTION_BUDGET } from "@/domain/applied"
import { SENDING } from "@/domain/change"
import { changeQuestion } from "@/domain/change-question"
import { lostVolumes } from "@/domain/drain-plan"
import {
  EVICTION_BUDGET_FIELDS,
  evictionCheck,
  evictionOutcome,
  isDeleting,
} from "@/domain/eviction"
import { isDaemonPod, isMirrorPod } from "@/domain/node-pods"
import { uidOf } from "@/domain/overview"
import { controllerOf } from "@/domain/owners"
import type { Listed } from "@/domain/read-note"
import { isSameKind, POD_KIND } from "@/domain/resource"

// What eviction loses and whether it will be recreated
function lossText(pod: unknown): string {
  if (isMirrorPod(pod))
    return "This is a static pod. The kubelet keeps running it."
  const controller = controllerOf(pod)
  const lost = lostVolumes(pod)
  return [
    controller === null
      ? "No controller recreates it."
      : isDaemonPod(pod)
        ? `DaemonSet ${controller.name} creates a new pod on the same node.`
        : `${controller.kind} ${controller.name} can create a new pod for it.`,
    ...(lost.length > 0 ? [`Its data is lost: ${lost.join(", ")}.`] : []),
    "A terminal or file transfer in it ends.",
  ].join(" ")
}

// Evict, which deletes a Pod while respecting PodDisruptionBudgets. When pressed, reads that
// namespace's PodDisruptionBudgets before asking.
// The API server decides whether to allow it, so it can be sent even if unreadable or currently not
// allowed.
export function useEvictAction(context: DetailActionContext): DetailAction[] {
  const {
    api,
    connectionId,
    connectionName,
    target,
    object,
    readError,
    editing,
    busy,
    readOnly,
  } = context
  const isPod = isSameKind(target.kind, POD_KIND)
  const uid = uidOf(object)
  const { change, send } = useObjectChange(context)
  const [asking, setAsking] = useState<Listed | null>(null)
  const [checking, setChecking] = useState(false)
  // A number advanced on every press. Reads arriving after cancellation do not raise a question.
  const round = useRef(0)
  const withdraw = () => {
    round.current += 1
    setChecking(false)
    setAsking(null)
  }
  const blocked = editing || readOnly
  // biome-ignore lint/correctness/useExhaustiveDependencies: stop asking if editing started, it can no longer be changed, or it was replaced by something else
  useEffect(() => {
    withdraw()
    return () => {
      round.current += 1
    }
  }, [blocked, uid])
  if (!isPod) return []

  const check = async () => {
    const current = ++round.current
    setChecking(true)
    const budgets = await readListed(
      context,
      objectReader(context),
      DISRUPTION_BUDGET,
      { namespace: target.namespace ?? "", fields: EVICTION_BUDGET_FIELDS },
    )
    if (current !== round.current) return
    setChecking(false)
    setAsking(budgets)
  }
  const found = asking && evictionCheck(object, asking)
  const budgetNote = !found
    ? ""
    : found.state === "open"
      ? found.note
        ? `${found.note}.`
        : found.budget === null
          ? "No PodDisruptionBudget holds it back."
          : ""
      : found.state === "blocked"
        ? `${found.reason}. The API server refuses until it allows one.`
        : found.state === "unknown"
          ? `${found.reason}. The API server decides whether it can be evicted.`
          : `${found.reason}.`
  const disabled = editing
    ? "Save or revert your edits first"
    : change.sending || busy
      ? SENDING
      : checking
        ? "Checking PodDisruptionBudgets"
        : uid
          ? isDeleting(object)
            ? "This pod is already being deleted"
            : null
          : readError
            ? "This pod could not be read"
            : "This pod has not been read yet"
  return [
    {
      id: "evict",
      label: "Evict",
      group: "change",
      primary: false,
      changes: true,
      needs: { verb: "create", subresource: "eviction" },
      disabled,
      pending: change.sending
        ? "The eviction is still being sent, and its result will not be shown here if you leave."
        : null,
      select: () => void check(),
      withdraw,
      question: asking && {
        question: changeQuestion({
          action: "Evict",
          kind: "pod",
          name: target.name,
          namespace: target.namespace,
          connection: connectionName,
        }),
        notes: [budgetNote, lossText(object)].filter(Boolean),
        cancel: "Cancel",
        confirm: "Evict pod",
        onCancel: withdraw,
        onConfirm: () => {
          withdraw()
          send(
            { doing: `Evicting ${target.name}`, done: "Evicted" },
            async () =>
              evictionOutcome(
                await api.evictPod(connectionId, { ...target, uid }),
              ),
            () => ({
              tone: "progress",
              text: "Eviction accepted. Waiting for the pod to stop",
            }),
            undefined,
            undefined,
            { tone: "done", text: `Evicted ${target.name}`, removed: true },
          )
        },
      },
      result: checking
        ? { tone: "progress", text: "Checking PodDisruptionBudgets…" }
        : change.line && !asking
          ? {
              ...change.line,
              ...(change.checkAgain && { onCheckAgain: change.checkAgain }),
              ...(!change.sending && { onDismiss: change.dismiss }),
            }
          : null,
    },
  ]
}
