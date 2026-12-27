import { useEffect, useMemo, useRef, useState } from "react"
import {
  objectReader,
  readListed,
  readOwner,
} from "@/adapter/in/hooks/object-reader"
import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import { managerNotes } from "@/adapter/in/hooks/useManagedBy"
import { useObjectChange } from "@/adapter/in/hooks/useObjectChange"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  APPLIED_SERVICE_FIELDS,
  DISRUPTION_BUDGET,
  DISRUPTION_BUDGET_FIELDS,
  NETWORK_POLICY_FIELDS,
} from "@/domain/applied"
import { SENDING } from "@/domain/change"
import { changeQuestion } from "@/domain/change-question"
import { isDeleting } from "@/domain/deletion"
import type { Forecast } from "@/domain/forecast"
import {
  ISOLATION_OWNER_FIELDS,
  type IsolationChoice,
  isolationChange,
  isolationEffects,
  isolationNotes,
  isolationOwner,
  isolationPlans,
  labelText,
} from "@/domain/isolation"
import { record } from "@/domain/json"
import { uidOf } from "@/domain/overview"
import { controllerOf } from "@/domain/owners"
import { isFinishedPod } from "@/domain/pod-removal"
import type { Listed } from "@/domain/read-note"
import type { Check } from "@/domain/references"
import {
  isSameKind,
  NETWORK_POLICY_KIND,
  POD_KIND,
  SERVICE_KIND,
} from "@/domain/resource"
import { SERVICE_POD_FIELDS } from "@/domain/row-fields"
import { labelsOf } from "@/domain/service-ports"

const REPLACED =
  "This pod was deleted and created again. Go back and refresh to see the new one."

// "Isolate..." in Actions. Only opens the work screen; sends no changes.
export function isolateActions({
  target,
  object,
  readError,
  busy,
  openWork,
}: DetailActionContext): DetailAction[] {
  if (!isSameKind(target.kind, POD_KIND)) return []
  const owner = controllerOf(object)
  return [
    {
      id: "isolate",
      label: "Isolate…",
      group: "change",
      primary: false,
      changes: true,
      needs: { verb: "patch" },
      disabled: busy
        ? SENDING
        : !uidOf(object)
          ? readError
            ? "This pod could not be read"
            : "This pod has not been read yet"
          : isDeleting(object)
            ? "This pod is being deleted"
            : isFinishedPod(object)
              ? "This pod has finished"
              : owner?.group === "" && owner.kind === "Node"
                ? "The kubelet manages this static pod"
                : null,
      select: () => openWork("isolate"),
    },
  ]
}

export interface IsolateWork extends DetailWorkFrame {
  question: string
  choices: {
    id: IsolationChoice
    label: string
    // Reason it cannot be chosen. null if it can.
    blocked: string | null
  }[]
  choice: IsolationChoice | null
  onChoose: (choice: IsolationChoice) => void
  // Labels to remove (app=web).
  removes: string[]
  effects: Forecast[]
  notes: string[]
  loading: boolean
  error: string
  // Reason it cannot proceed. null if it can.
  blocked: string | null
  readOnly: boolean
  onReadAgain: () => void
  onCancel: () => void
  onConfirm: () => void
}

// Work screen that removes labels from a running Pod to detach it from Services and its workload.
// When opened and on Read again, reads the Pod, its owner, Services, PodDisruptionBudgets,
// NetworkPolicies and other Pods once each.
export function useIsolateWork(context: DetailWorkContext): IsolateWork | null {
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
  const isOpen = isPod && context.open === "isolate"
  const uid = uidOf(object)
  const { change, send } = useObjectChange(context)
  const [chosen, setChosen] = useState<IsolationChoice | null>(null)
  const openId = useRef(context.open)
  useEffect(() => {
    openId.current = context.open
  })
  // Number advanced on every open. On reopening, discards the selections and reads the current
  // values.
  const [opening, setOpening] = useState({ isOpen, round: 0 })
  if (opening.isOpen !== isOpen) {
    setOpening({ isOpen, round: opening.round + (isOpen ? 1 : 0) })
    setChosen(null)
  }
  const namespace = target.namespace ?? ""
  const reader = objectReader(context)
  const read = useRead(
    isOpen
      ? async () => {
          // The owner is that of the Pod just read. It can differ from the owner in the object the
          // pane read earlier.
          const readPod = async () => {
            const pod = await api.readObject(connectionId, target)
            const controller =
              pod.kind === "read" ? controllerOf(pod.object) : null
            const owner: Check = controller
              ? await readOwner(
                  context,
                  reader,
                  controller,
                  namespace,
                  ISOLATION_OWNER_FIELDS,
                )
              : { state: "unchecked" }
            return { pod, owner }
          }
          const shorten = (list: Listed) => ({
            ...list,
            error: list.error && brief(list.error),
          })
          const [{ pod, owner }, services, budgets, policies, pods] =
            await Promise.all([
              readPod(),
              reader.many(SERVICE_KIND, {
                namespace,
                fields: APPLIED_SERVICE_FIELDS,
              }),
              readListed(context, reader, DISRUPTION_BUDGET, {
                namespace,
                fields: DISRUPTION_BUDGET_FIELDS,
              }),
              reader.many(NETWORK_POLICY_KIND, {
                namespace,
                // The receiving side's rules are also needed to match ports referred to by name.
                fields: [...NETWORK_POLICY_FIELDS, "spec/ingress"],
              }),
              reader.many(POD_KIND, { namespace, fields: SERVICE_POD_FIELDS }),
            ])
          if (pod.kind === "refused") return pod
          return {
            kind: "read" as const,
            readAt: pod.readAt,
            pod: pod.object,
            owner:
              owner.state === "unknown"
                ? { ...owner, reason: brief(owner.reason) }
                : owner,
            reads: {
              services: shorten(services),
              budgets: shorten(budgets),
              policies: shorten(policies),
              pods: shorten(pods),
            },
          }
        }
      : null,
    {
      key: JSON.stringify([connectionId, uid, opening.round]),
      every: "open",
      active,
    },
  )
  // While re-reading, and when the re-read failed, what was read before must not be used.
  const settled = read.loading || read.error ? null : read.value
  const gone = settled !== null && uidOf(settled.pod) !== uid
  const value = gone ? null : settled
  const labels = useMemo(
    () => labelsOf(record(record(value?.pod).metadata).labels),
    [value],
  )
  const owner = controllerOf(value?.pod)
  const plans = useMemo(
    () =>
      value &&
      isolationPlans(
        labels,
        isolationOwner(controllerOf(value.pod), value.owner),
        value.reads,
      ),
    [value, labels],
  )
  // Until the user chooses, and when a re-read makes the choice unavailable, preselects the
  // selectable option with the smaller impact.
  const choice =
    ([chosen, "traffic", "owner"] as const).find(
      (id) => id && plans && "remove" in plans[id],
    ) ?? null
  const plan = plans && choice ? plans[choice] : null
  const remove = plan && "remove" in plan ? plan.remove : null
  const effects = useMemo(
    () =>
      value && remove ? isolationEffects(value.pod, remove, value.reads) : [],
    [value, remove],
  )
  if (!isPod) return null

  const who = owner ? `${owner.kind} ${owner.name}` : "its controller"
  const labelOf = (id: IsolationChoice) =>
    id === "traffic"
      ? "Stop Service traffic only"
      : owner
        ? `Also remove from ${who}`
        : "Also remove from its controller"
  const { line, sending, checkAgain, dismiss } = change
  const blocked = unsaved
    ? "Save or revert your changes first"
    : sending
      ? "The change is being sent"
      : value === null
        ? gone
          ? REPLACED
          : read.error
            ? "This pod could not be read"
            : "Reading what selects this pod"
        : remove === null
          ? "Neither choice is possible for this pod"
          : null

  return {
    title: `Isolate ${target.name}`,
    dirty: false,
    discard: () => setChosen(null),
    result: line && {
      ...line,
      ...(checkAgain && { onCheckAgain: checkAgain }),
      ...(!sending && { onDismiss: dismiss }),
    },
    pending: sending
      ? "The change is still being sent, and its result will not be shown here if you leave."
      : null,
    question: changeQuestion({
      action: "Isolate",
      kind: "pod",
      name: target.name,
      namespace: target.namespace,
      connection: connectionName,
    }),
    choices: plans
      ? (["traffic", "owner"] as const).map((id) => {
          const plan = plans[id]
          return {
            id,
            label: labelOf(id),
            blocked: "blocked" in plan ? plan.blocked : null,
          }
        })
      : [],
    choice,
    onChoose: setChosen,
    removes: remove ? labelText(labels, remove) : [],
    effects,
    notes:
      remove && choice
        ? [
            ...(choice === "traffic" &&
            value &&
            isolationOwner(owner, value.owner).state === "opaque"
              ? [`${who} may also use these labels. This can't be checked.`]
              : []),
            ...isolationNotes(choice, owner, target.name),
            ...managerNotes(managedBy),
          ]
        : [],
    loading: read.loading,
    error: gone
      ? REPLACED
      : read.error && `Could not read this pod: ${brief(read.error)}`,
    blocked,
    readOnly,
    onReadAgain: () => {
      dismiss()
      // The user asked, so also resends what was rejected for lack of permission.
      context.refusals.clear()
      read.refresh()
    },
    onCancel: closeWork,
    onConfirm: () => {
      if (blocked || !remove || !choice) return
      onSent("isolate")
      const removed = `Removed ${labelText(labels, remove).join(", ")}`
      send(
        { doing: `Isolating ${target.name}`, done: removed },
        () =>
          api.changeObject(
            connectionId,
            { ...target, uid },
            isolationChange(labels, remove),
          ),
        // Until the controller lets go, no replacement Pod is created either.
        (now) =>
          choice === "owner" && owner && controllerOf(now)?.uid === owner.uid
            ? { tone: "progress", text: `Waiting for ${who} to release it` }
            : {
                tone: "done",
                text: removed,
                detail:
                  choice === "owner" && owner
                    ? `${who} no longer manages this pod. It runs until you delete it.`
                    : "Services no longer send new connections to this pod.",
              },
        () =>
          "Nothing was changed: the labels of this pod changed after they were read. Press Read again.",
        () => {
          // If the user moved to another work screen while sending, that one is not closed.
          if (openId.current === "isolate") closeWork()
        },
      )
    },
  }
}
