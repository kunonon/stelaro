import { useEffect, useState } from "react"
import type {
  DetailAction,
  DetailActionContext,
  DetailQuestion,
} from "@/adapter/in/hooks/useDetailActions"
import { useObjectChange } from "@/adapter/in/hooks/useObjectChange"
import { type ObjectChange, SENDING } from "@/domain/change"
import { changeQuestion } from "@/domain/change-question"
import {
  cordonChange,
  isOutOfService,
  outOfServiceChange,
} from "@/domain/node-change"
import { isCordoned } from "@/domain/node-fit"
import { resourceVersionOf, uidOf } from "@/domain/overview"
import { isSameKind, NODE_KIND } from "@/domain/resource"
import { nodePlaceOf } from "@/domain/storage"

type Id = "cordon" | "out-of-service"

// Cordon and Uncordon of a Node, the action that opens the Drain screen, and adding and removing
// the taint on a stopped Node (the Stuck on this node section).
export function useNodeActions(context: DetailActionContext): DetailAction[] {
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
    nodeDrain,
    openWork,
  } = context
  const uid = uidOf(object)
  const own = useObjectChange(context)
  const { change } = own
  // The operation being asked about, whether the Node was already cordoned (or had the taint) as of
  // asking, and the Node name typed to confirm.
  const [asking, setAsking] = useState<{
    id: Id
    was: boolean
    typed: string
  } | null>(null)
  const [last, setLast] = useState<Id>("cordon")
  const blocked = editing || readOnly
  // biome-ignore lint/correctness/useExhaustiveDependencies: stops asking when editing starts, changes become impossible or it becomes a different object
  useEffect(() => setAsking(null), [blocked, uid])
  if (!isSameKind(target.kind, NODE_KIND)) return []

  const { name } = target
  const cordoned = isCordoned(object)
  const marked = isOutOfService(object)
  const { ready } = nodePlaceOf(object)
  const stateOf = (id: Id) => (id === "cordon" ? cordoned : marked)
  const showsTaint = marked || (uid !== "" && ready !== "Ready")
  // Someone else changed the node while asking, or the taint can no longer be added. Do not
  // silently flip the direction of the question.
  if (
    asking !== null &&
    (asking.was !== stateOf(asking.id) ||
      (asking.id === "out-of-service" && !showsTaint))
  )
    setAsking(null)
  const disabled = editing
    ? "Save or revert your edits first"
    : change.sending || busy
      ? SENDING
      : uid
        ? null
        : readError
          ? "This node could not be read"
          : "This node has not been read yet"
  const question = (
    action: string,
    notes: string[],
    rest: Pick<DetailQuestion, "confirm" | "onConfirm"> &
      Partial<DetailQuestion>,
  ): DetailQuestion => ({
    question: changeQuestion({
      action,
      kind: "node",
      name,
      namespace: null,
      connection: connectionName,
    }),
    notes,
    cancel: "Cancel",
    onCancel: () => setAsking(null),
    ...rest,
  })
  const send = (
    id: Id,
    doing: string,
    done: string,
    apply: () => Promise<{ change: ObjectChange; resourceVersion?: string }>,
    isDone: (now: unknown) => boolean,
  ) => {
    setAsking(null)
    setLast(id)
    own.send(
      { doing, done },
      async () => {
        const { change, resourceVersion } = await apply()
        return api.changeObject(
          connectionId,
          { ...target, uid, resourceVersion },
          change,
        )
      },
      (now) =>
        isDone(now)
          ? { tone: "done", text: done }
          : {
              tone: "note",
              text: `${done}, but it was changed back after that`,
            },
    )
  }

  // Taints are replaced as a whole list, so what was read just before sending is verified.
  const sendTaint = (mark: boolean) =>
    send(
      "out-of-service",
      mark ? `Marking ${name} as out of service` : "Removing the taint",
      mark ? "Marked as out of service" : "Out-of-service taint removed",
      async () => {
        const found = await own.read()
        if ("gone" in found) return Promise.reject(found.gone)
        if (mark && nodePlaceOf(found.object).ready === "Ready")
          return Promise.reject("This node is Ready again")
        if (isOutOfService(found.object) === mark)
          return Promise.reject(
            mark
              ? "This node already has an out-of-service taint"
              : "This node has no out-of-service taint anymore",
          )
        return {
          change: outOfServiceChange(found.object, mark),
          resourceVersion: resourceVersionOf(found.object),
        }
      },
      (now) => isOutOfService(now) === mark,
    )

  const cordonQuestion = cordoned
    ? question("Uncordon", ["New pods can be placed on it again."], {
        confirm: "Uncordon node",
        onConfirm: () =>
          send(
            "cordon",
            `Uncordoning ${name}`,
            "Uncordoned",
            async () => ({ change: cordonChange(false) }),
            (now) => !isCordoned(now),
          ),
      })
    : question(
        "Cordon",
        [
          "New pods are not placed on it, except those that tolerate the cordon, such as DaemonSet pods. Its running pods stay.",
        ],
        {
          confirm: "Cordon node",
          onConfirm: () =>
            send(
              "cordon",
              `Cordoning ${name}`,
              "Cordoned",
              async () => ({ change: cordonChange(true) }),
              isCordoned,
            ),
        },
      )
  const typed = asking?.typed ?? ""
  const taintQuestion = marked
    ? question(
        "Remove the out-of-service taint from",
        [
          "Do this after the node is back. Pods without a toleration can be placed on it again.",
        ],
        { confirm: "Remove taint", onConfirm: () => sendTaint(false) },
      )
    : question(
        "Add the out-of-service taint to",
        [
          // Lengths that fit one line each, even in a narrow window, so as to fit in the bar under
          // the header.
          "This app can't check the node is shut down. If it isn't, volume data can be damaged.",
          "Pods that don't tolerate it are deleted by force, and their volumes are detached.",
        ],
        {
          input: {
            kind: "text",
            label: "Type the node name",
            value: typed,
            onChange: (typed) => setAsking(asking && { ...asking, typed }),
          },
          blocked:
            typed === name ? null : `Type ${name} to confirm it is shut down.`,
          confirm: "Mark as out of service",
          onConfirm: () => {
            if (typed === name) sendTaint(true)
          },
        },
      )

  const shown: Id =
    last === "out-of-service" && !marked && ready === "Ready" ? "cordon" : last
  const action = (
    id: Id,
    rest: Pick<DetailAction, "label" | "primary"> & Partial<DetailAction>,
    ask: DetailQuestion,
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
    select: () => setAsking({ id, was: stateOf(id), typed: "" }),
    question: asking?.id === id && uid ? ask : null,
    result:
      change.line && !asking && shown === id
        ? {
            ...change.line,
            ...(change.checkAgain && { onCheckAgain: change.checkAgain }),
            ...(!change.sending && { onDismiss: change.dismiss }),
          }
        : null,
    ...rest,
  })
  return [
    action(
      "cordon",
      {
        label: cordoned ? "Uncordon" : "Cordon",
        primary: true,
        disabled:
          disabled ??
          (nodeDrain.isDraining(name) ? "This node is being drained" : null),
      },
      cordonQuestion,
    ),
    // What would get in the way can be checked even in read-only. The start button is on the work
    // screen.
    {
      id: "drain",
      label: "Drain…",
      group: "change",
      primary: true,
      changes: false,
      disabled: null,
      select: () => openWork("drain"),
    },
    ...(showsTaint
      ? [
          action(
            "out-of-service",
            {
              label: marked
                ? "Remove out-of-service taint"
                : "Mark as out of service…",
              section: "stuck",
              primary: false,
            },
            taintQuestion,
          ),
        ]
      : []),
  ]
}
