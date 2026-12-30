import { useEffect, useRef, useState } from "react"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import {
  autoscalerNotes,
  useAutoscalers,
} from "@/adapter/in/hooks/useAutoscalers"
import type { SentChange } from "@/adapter/in/hooks/useChange"
import type {
  DetailAction,
  DetailActionContext,
  DetailQuestion,
} from "@/adapter/in/hooks/useDetailActions"
import { managerNotes } from "@/adapter/in/hooks/useManagedBy"
import { useObjectChange } from "@/adapter/in/hooks/useObjectChange"
import {
  type ObjectChange,
  type ResultLine,
  SENDING,
  scaleChange,
} from "@/domain/change"
import { changeQuestion } from "@/domain/change-question"
import { errorText } from "@/domain/error-text"
import { mayRevert } from "@/domain/managed-by"
import {
  HOLD_NOTES,
  holdBlocker,
  type NextUpdate,
  nextUpdate,
  PUT_BACK_NOTE,
  partitionChange,
  partitionChangedText,
  type ReplicaPods,
  releaseBlocker,
  releaseNotes,
  replicaPods,
  UPDATE_POD_FIELDS,
  updateLine,
  updateNotes,
} from "@/domain/ordinal-updates"
import { podSelectorOf, uidOf } from "@/domain/overview"
import { apiVersionOf, POD_KIND } from "@/domain/resource"
import { podCounts, rolloutKindOf, rolloutSettings } from "@/domain/rollout"
import {
  holdLine,
  isPausable,
  isPaused,
  PAUSE_NOTES,
  pauseBlocker,
  pauseChange,
  pauseLine,
  replicasChangedText,
  replicasOf,
  restartBlocker,
  restartChange,
  restartNotes,
  resumeNotes,
  rolloutLine,
  scaleLine,
  scaleNotes,
} from "@/domain/workload-change"

type Id =
  | "restart"
  | "scale"
  | "pause-rollout"
  | "hold-updates"
  | "update-next"
  | "release-updates"

// What is being asked. object is the body read right before asking.
interface Asking {
  id: Id
  object: unknown
  // The characters typed into the replicas field.
  typed: string
  // The Pods per ordinal, read before advancing a StatefulSet update.
  pods?: ReplicaPods
}

const UNREAD_PODS: ReplicaPods = {
  state: "unread",
  reason: "the pods have not been read yet",
}

// Restart and replica changes (heading) and pausing and resuming updates (Rollout section) for
// Deployment, StatefulSet and DaemonSet,
// and stopping a StatefulSet update to advance it one at a time (above the per-ordinal table).
// All of them ask after re-reading the body once pressed (so that the numbers on screen are not
// stale, the impact and current replicas are told correctly, and a finished update is not paused).
// The changes to send share one useChange and are sent one at a time.
export function useWorkloadActions(
  context: DetailActionContext,
): DetailAction[] {
  const {
    api,
    connectionId,
    connectionName,
    target,
    object,
    readError,
    managedBy,
    editing,
    readOnly,
    visible,
  } = context
  const uid = uidOf(object)
  const own = useObjectChange(context)
  const { change } = own
  const [asking, setAsking] = useState<Asking | null>(null)
  // The action being read before asking, and the reason it was not sent.
  const [checking, setChecking] = useState<Id | null>(null)
  const [note, setNote] = useState<{ id: Id; line: ResultLine } | null>(null)
  // The last action sent. The result line is attached to that action.
  const [last, setLast] = useState<Id>("restart")
  // A number advanced on each press, so that an old read that arrives later does not replace the
  // new question.
  const round = useRef(0)
  const latest = useRef(context)
  useEffect(() => {
    latest.current = context
  })
  const withdraw = () => {
    round.current += 1
    setChecking(null)
    setAsking(null)
  }
  // Stop asking when editing starts, it can no longer be changed, or it switches to another object.
  const blocked = editing || readOnly
  // biome-ignore lint/correctness/useExhaustiveDependencies: cancel only once when the condition changes
  useEffect(() => {
    withdraw()
    return () => {
      round.current += 1
    }
  }, [blocked, uid])
  // The reason for not sending belongs to the previous object.
  // biome-ignore lint/correctness/useExhaustiveDependencies: discard when switched to another object
  useEffect(() => setNote(null), [uid])

  // If the overview section has read the same list, use it.
  const ownAutoscalers = useAutoscalers(context, {
    wanted: asking?.id === "scale" && context.autoscalers === null,
    active: visible,
  })
  const { autoscalers, error, truncated } =
    context.autoscalers ?? ownAutoscalers

  // Decided by the opened kind, not the body, so that the buttons appear before reading.
  const rollout = rolloutKindOf({
    apiVersion: apiVersionOf(target.kind),
    kind: target.kind.kind,
  })
  const paused = isPaused(object)
  // Only a Deployment can be paused mid-update.
  const showsPause = rollout === "Deployment" && (paused || isPausable(object))
  // While asking, there was nothing left to pause, or someone else paused or resumed it. Do not
  // silently flip the direction of the question.
  if (
    asking?.id === "pause-rollout" &&
    (!showsPause || isPaused(asking.object) !== paused)
  )
    setAsking(null)
  // With 0 replicas, there is neither an update to pause nor a Pod to advance.
  const showsHold =
    rollout === "StatefulSet" &&
    object !== null &&
    podCounts(object).desired > 0
  const showsRelease = showsHold && rolloutSettings(object).partition > 0
  if (
    (asking?.id === "release-updates" && !showsRelease) ||
    ((asking?.id === "hold-updates" || asking?.id === "update-next") &&
      !showsHold)
  )
    setAsking(null)
  if (rollout === null) return []
  const kind = rollout.toLowerCase()

  // Reads the current revision of the Pods under it. This is a read at press time, so remembered
  // rejections are not used.
  const readPods = async (current: unknown): Promise<ReplicaPods> => {
    const outcome = await sendAlways("", () =>
      api.readObjects(connectionId, POD_KIND, {
        namespace: target.namespace ?? "",
        labelSelector: podSelectorOf(current) ?? undefined,
        fields: UPDATE_POD_FIELDS,
      }),
    )
    return outcome.kind === "read"
      ? replicaPods(current, outcome.table.rows, outcome.table.truncated)
      : { state: "unread", reason: errorText(outcome.error) }
  }

  // Re-reads the body before asking. If there is a reason, shows why it is not sent without asking.
  // With withPods, then also reads the Pods under it.
  const check = async (
    id: Id,
    reason: (object: unknown, pods: ReplicaPods) => string | null,
    typed: (object: unknown) => string,
    withPods = false,
  ) => {
    const current = ++round.current
    // Continue watching the previously sent change. Hide the line only while asking, and restore it
    // on cancel.
    setNote(null)
    setChecking(id)
    let next: Asking | null = null
    let line: ResultLine | null = null
    try {
      const found = await own.read()
      if ("gone" in found) line = { tone: "failed", text: found.gone }
      else {
        const pods = withPods ? await readPods(found.object) : UNREAD_PODS
        const why = reason(found.object, pods)
        if (why === null)
          next = { id, object: found.object, typed: typed(found.object), pods }
        else line = { tone: "note", text: why }
        if (current === round.current) latest.current.onRead(found.object)
      }
    } catch (cause) {
      line = {
        tone: "failed",
        text: `Nothing was sent: could not read the current state of this ${kind}`,
        detail: errorText(cause),
      }
    }
    if (current !== round.current) return
    setChecking(null)
    setAsking(next)
    setNote(line && { id, line })
  }

  const send = (
    id: Id,
    request: Pick<SentChange, "doing" | "done">,
    objectChange: ObjectChange,
    judge: (object: unknown) => ResultLine,
    changedText?: (object: unknown) => string | null,
    // What to check right before sending. Rejects if it cannot be sent.
    verify?: () => Promise<void>,
  ) => {
    withdraw()
    setLast(id)
    own.send(
      request,
      async () => {
        await verify?.()
        return api.changeObject(connectionId, { ...target, uid }, objectChange)
      },
      judge,
      changedText,
    )
  }

  // Sets partition to to. If rejected because partition or replicas changed after reading, writes
  // what changed.
  const sendPartition = (
    id: Id,
    before: unknown,
    to: number,
    request: Pick<SentChange, "doing" | "done">,
    judge: (object: unknown) => ResultLine,
    verify?: () => Promise<void>,
  ) =>
    send(
      id,
      request,
      partitionChange(before, to),
      judge,
      (now) =>
        partitionChangedText(now, rolloutSettings(before).partition) ??
        replicasChangedText(now, podCounts(before).desired),
      verify,
    )

  const managers = managerNotes(managedBy)
  // While confirming, and for what could not be confirmed, leave it to the managers sentence.
  const putBack =
    managedBy && !managedBy.checking && mayRevert(managedBy.value)
      ? [PUT_BACK_NOTE]
      : []
  const question = (
    action: string,
    notes: readonly string[],
    rest: Pick<DetailQuestion, "confirm" | "onConfirm"> &
      Partial<DetailQuestion>,
    // Sentences that follow the managers sentence.
    afterManagers: readonly string[] = [],
  ): DetailQuestion => ({
    question: changeQuestion({
      action,
      kind,
      name: target.name,
      namespace: target.namespace,
      connection: connectionName,
    }),
    notes: [...notes, ...managers, ...afterManagers],
    cancel: "Cancel",
    onCancel: withdraw,
    ...rest,
  })

  const questionOf = (id: Id): DetailQuestion | null => {
    if (asking?.id !== id || uidOf(asking.object) !== uid) return null
    const { object, typed, pods = UNREAD_PODS } = asking
    if (id === "restart")
      return question("Restart", restartNotes(object), {
        confirm: `Restart ${kind}`,
        onConfirm: () =>
          send(
            id,
            { doing: `Restarting ${target.name}`, done: "Restarted" },
            restartChange(new Date().toISOString()),
            (now) =>
              rolloutLine(now, { verb: "Restarting", done: "Restarted" }),
          ),
      })
    if (id === "scale") {
      const from = podCounts(object).desired
      const to = replicasOf(typed)
      return question(
        "Scale",
        [
          ...scaleNotes(object, to, autoscalers ?? []),
          ...autoscalerNotes({ autoscalers, error, truncated }),
        ],
        {
          input: {
            kind: "number",
            label: "Replicas",
            value: typed,
            onChange: (typed) => setAsking({ ...asking, typed }),
          },
          blocked:
            to === null
              ? "Enter a whole number, 0 or more."
              : to === from
                ? `This ${kind} already has ${from} ${from === 1 ? "replica" : "replicas"}. Enter a different number.`
                : null,
          confirm:
            to === null || to === from
              ? "Scale"
              : to === 0
                ? "Stop all pods"
                : `Scale to ${to}`,
          onConfirm: () => {
            if (to === null || to === from) return
            send(
              id,
              { doing: `Scaling to ${to}`, done: `Scaled to ${to}` },
              scaleChange(from, to),
              (now) => scaleLine(now, from, to),
              (now) => replicasChangedText(now, from),
            )
          },
        },
      )
    }
    if (id === "hold-updates")
      return question(
        "Hold updates of",
        HOLD_NOTES,
        {
          confirm: "Hold updates",
          onConfirm: () =>
            sendPartition(
              id,
              object,
              podCounts(object).desired,
              { doing: "Holding updates", done: "Updates held" },
              holdLine,
            ),
        },
        putBack,
      )
    if (id === "release-updates")
      return question("Release updates of", releaseNotes(object, pods), {
        confirm: "Release updates",
        onConfirm: () =>
          sendPartition(
            id,
            object,
            0,
            { doing: "Releasing updates", done: "Updates released" },
            (now) =>
              rolloutLine(now, { verb: "Updating", done: "Updates released" }),
          ),
      })
    if (id === "update-next") {
      const step = nextUpdate(object, pods)
      if ("blocked" in step) return null
      return question(
        `Update ${step.name} of`,
        updateNotes(object, step, pods),
        {
          confirm: `Update ${step.name} only`,
          onConfirm: () =>
            sendPartition(
              id,
              object,
              step.partition,
              {
                doing: `Updating ${step.name}`,
                done: `${step.name} updated`,
              },
              (now) => updateLine(now, object, step.name),
              // If a Pod at an intermediate ordinal is recreated with the previous revision while
              // asking, the two are swapped.
              async () => {
                const again = nextUpdate(object, await readPods(object))
                if ("blocked" in again) throw again.blocked
                if (again.partition !== step.partition)
                  throw `The pods changed since you opened this. ${again.name} is next now.`
              },
            ),
        },
        // At 0, all Pods become the new revision, so no Pod is left to be updated if the partition
        // is put back.
        step.partition > 0 ? putBack : [],
      )
    }
    return isPaused(object)
      ? question("Resume the rollout of", resumeNotes(object), {
          confirm: "Resume rollout",
          onConfirm: () =>
            send(
              id,
              { doing: "Resuming the rollout", done: "Rollout resumed" },
              pauseChange(false),
              (now) =>
                rolloutLine(now, {
                  verb: "Updating",
                  done: "Rollout resumed",
                }),
              (now) => pauseBlocker(now, false),
            ),
        })
      : question("Pause the rollout of", PAUSE_NOTES, {
          confirm: "Pause rollout",
          onConfirm: () =>
            send(
              id,
              { doing: "Pausing the rollout", done: "Rollout paused" },
              pauseChange(true),
              pauseLine,
            ),
        })
  }

  const disabled = editing
    ? "Save or revert your edits first"
    : change.sending || context.busy
      ? SENDING
      : checking
        ? "Checking the current state"
        : uid
          ? null
          : readError
            ? `This ${kind} could not be read`
            : `This ${kind} has not been read yet`
  // The pause button disappears when the update finishes, and the ordinal table buttons disappear
  // with replicas or partition. Move the result line to Restart so that it remains.
  const owner = checking ?? note?.id ?? last
  const holder =
    (owner === "pause-rollout" && !showsPause) ||
    (owner === "release-updates" && !showsRelease) ||
    ((owner === "hold-updates" || owner === "update-next") && !showsHold)
      ? "restart"
      : owner
  const line: ResultLine | null = checking
    ? { tone: "progress", text: "Checking the current state…" }
    : (note?.line ?? (asking ? null : change.line))
  const action = (
    id: Id,
    rest: Pick<DetailAction, "label" | "primary" | "select"> &
      Partial<DetailAction>,
  ): DetailAction => ({
    id,
    group: "change",
    changes: true,
    needs: { verb: "patch" },
    disabled,
    pending:
      change.sending && last === id
        ? "The change is still being sent, and its result will not be shown here if you leave."
        : null,
    question: questionOf(id),
    result:
      line && holder === id
        ? {
            ...line,
            ...(!checking &&
              !note &&
              change.checkAgain && { onCheckAgain: change.checkAgain }),
            ...(!change.sending &&
              !checking && {
                onDismiss: note ? () => setNote(null) : change.dismiss,
              }),
          }
        : null,
    withdraw,
    ...rest,
  })
  // The next one as seen from the Pods on screen. Used only to show the name. When pressed, re-read
  // and decide again.
  const next: NextUpdate | null = showsHold
    ? nextUpdate(
        object,
        context.podTable
          ? replicaPods(
              object,
              context.podTable.rows,
              context.podTable.truncated,
            )
          : context.podsError
            ? { state: "unread", reason: context.brief(context.podsError) }
            : null,
      )
    : null
  return [
    action("restart", {
      label: "Restart",
      primary: true,
      select: () => void check("restart", restartBlocker, () => ""),
    }),
    ...(rollout === "DaemonSet"
      ? []
      : [
          action("scale", {
            label: "Scale",
            primary: true,
            needs: { verb: "patch", subresource: "scale" },
            select: () =>
              void check(
                "scale",
                () => null,
                (now) => String(podCounts(now).desired),
              ),
          }),
        ]),
    ...(showsPause
      ? [
          action("pause-rollout", {
            label: paused ? "Resume rollout" : "Pause rollout",
            section: "rollout",
            primary: false,
            select: () =>
              void check(
                "pause-rollout",
                (now) => pauseBlocker(now, !paused),
                () => "",
              ),
          }),
        ]
      : []),
    ...(next
      ? [
          action("hold-updates", {
            label: "Hold updates",
            section: "pods",
            primary: false,
            disabled: disabled ?? holdBlocker(object),
            select: () => void check("hold-updates", holdBlocker, () => ""),
          }),
          action("update-next", {
            label:
              "name" in next ? `Update ${next.name} only` : "Update next pod",
            section: "pods",
            primary: false,
            disabled: disabled ?? ("blocked" in next ? next.blocked : null),
            select: () =>
              void check(
                "update-next",
                (now, pods) => {
                  const step = nextUpdate(now, pods)
                  return "blocked" in step ? step.blocked : null
                },
                () => "",
                true,
              ),
          }),
        ]
      : []),
    ...(showsRelease
      ? [
          action("release-updates", {
            label: "Release updates",
            section: "pods",
            primary: false,
            disabled: disabled ?? releaseBlocker(object),
            select: () =>
              void check("release-updates", releaseBlocker, () => "", true),
          }),
        ]
      : []),
  ]
}
