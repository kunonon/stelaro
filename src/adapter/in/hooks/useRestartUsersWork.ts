import { useEffect, useRef, useState } from "react"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { type Progress, settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { QueueItem } from "@/adapter/in/hooks/useChangeQueue"
import type { DetailResult } from "@/adapter/in/hooks/useDetailActions"
import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { RestartCandidate } from "@/adapter/in/hooks/useUsedBy"
import type { AccessNeed } from "@/domain/access"
import type { ChangeTarget, Follow, QueuedChange } from "@/domain/change"
import { changeQuestion } from "@/domain/change-question"
import { errorText } from "@/domain/error-text"
import { record, text } from "@/domain/json"
import { uidOf } from "@/domain/overview"
import { plural } from "@/domain/plural"
import type { ResourceKind } from "@/domain/resource"
import { podCounts } from "@/domain/rollout"
import {
  restartBlocker,
  restartChange,
  restartNotes,
  rolloutLine,
} from "@/domain/workload-change"
import type { ClusterApi } from "@/port/cluster-api"

const REPLACED = "It was deleted and created again."
const DELETED = "It no longer exists."

export interface RestartRow {
  uid: string
  kind: string
  name: string
  // Whether the values in use may be older than the last write.
  stale: boolean
  pods: number | null
  strategy: string
  // What happens.
  notes: string[]
  // Reason it cannot be selected. null if selectable.
  blocked: string | null
  // Permission needed.
  need: AccessNeed
}

export interface RestartUsersWork extends DetailWorkFrame {
  // null until read.
  rows: RestartRow[] | null
  picked: ReadonlySet<string>
  onPick: (uid: string, picked: boolean) => void
  readOnly: boolean
  // Whether candidates are being read. Previous rows are kept.
  loading: boolean
  progress: Progress | null
  // Reason it cannot start regardless of the selection. null if it can start.
  blocked: string | null
  questionOf: (rows: readonly RestartRow[]) => string
  onConfirm: (rows: readonly RestartRow[]) => void
  onReadAgain: () => void
  onCancel: () => void
}

export const restartNeed = ({
  group,
  plural,
}: Pick<ResourceKind, "group" | "plural">): AccessNeed => ({
  verb: "patch",
  on: { group, plural },
})

const strategyOf = (object: unknown) => {
  const { strategy, updateStrategy } = record(record(object).spec)
  return text(record(strategy ?? updateStrategy).type) || "RollingUpdate"
}

// Progress of a restarted workload. If it disappeared or was recreated, fails on the spot.
function followRestart(
  api: Pick<ClusterApi, "readObject">,
  connectionId: string,
  target: ChangeTarget,
): Follow {
  return {
    read: async () => {
      const outcome = await api.readObject(connectionId, target)
      // Throws retryable failures and keeps reading.
      if (outcome.kind === "refused" && outcome.retryable) throw outcome.error
      return outcome
    },
    judge: (value) => {
      const outcome = value as Awaited<ReturnType<ClusterApi["readObject"]>>
      if (outcome.kind === "refused")
        return outcome.code === 404
          ? { tone: "failed", text: DELETED }
          : {
              tone: "failed",
              text: "The restart was sent, but its progress could not be read",
              detail: errorText(outcome.error),
            }
      return uidOf(outcome.object) === target.uid
        ? rolloutLine(outcome.object, {
            verb: "Restarting",
            done: "Restarted",
          })
        : { tone: "failed", text: REPLACED }
    },
  }
}

// Row below the heading for restarts started from this pane. The row above the tab may be hidden
// under the pane.
function restartResult(items: readonly QueueItem[]): DetailResult {
  const count = (...states: QueueItem["state"][]) =>
    items.filter(({ state }) => states.includes(state)).length
  const running = count("waiting", "sending", "following") > 0
  const done = count("done")
  const failed = count("failed")
  const rest = [
    [failed, "failed"],
    [count("unchecked"), "sent but not checked to the end"],
    [count("notSent"), "not sent"],
  ].flatMap(([number, what]) => (number ? [`${number} ${what}`] : []))
  const all = plural(items.length, "workload")
  return {
    tone: running
      ? "progress"
      : failed > 0
        ? "failed"
        : rest.length > 0
          ? "note"
          : "done",
    text: running
      ? `Restarting ${all}: ${[`${done} done`, ...rest].join(", ")}`
      : rest.length > 0
        ? `Restarted ${done} of ${all}: ${rest.join(", ")}`
        : `Restarted ${all}`,
    detail: items
      .flatMap(({ target, line }) =>
        line
          ? [
              `${target.kind.kind} ${target.name}: ${[line.text, line.detail].filter(Boolean).join(". ")}`,
            ]
          : [],
      )
      .join("\n"),
  }
}

// Work screen for choosing from workloads that use a ConfigMap or Secret and restarting them one by
// one. Re-reads candidates when opened to decide selectability and impact. Sending and watching
// through are the tab's operation (useChangeQueue) and continue even when the pane is closed.
export function useRestartUsersWork(
  {
    api,
    connectionId,
    connectionName,
    target,
    active,
    reconnects,
    readOnly,
    usedBy,
    changeQueue,
    brief,
    closeWork,
    onSent,
  }: DetailWorkContext,
  shown: boolean,
): RestartUsersWork | null {
  const candidates = usedBy?.restartable ?? []
  // Until re-chosen, those likely running on old values are selected.
  const [choice, setChoice] = useState<ReadonlySet<string> | null>(null)
  const { value, loading, progress, refresh } = useRead(
    shown && candidates.length > 0
      ? async (onProgress) => {
          const results = await settleLimited(
            candidates.map(
              ({ kind, name }) =>
                () =>
                  sendAlways("", () =>
                    api.readObject(connectionId, {
                      kind,
                      namespace: target.namespace,
                      name,
                    }),
                  ),
            ),
            undefined,
            undefined,
            onProgress,
          )
          return {
            kind: "read" as const,
            readAt: Date.now(),
            found: new Map(
              candidates.map(({ uid }, at) => {
                const result = results[at]
                return [
                  uid,
                  result.status === "fulfilled" ? result.value : null,
                ]
              }),
            ),
          }
        }
      : null,
    {
      key: JSON.stringify([connectionId, candidates.map(({ uid }) => uid)]),
      every: "open",
      active,
      reloads: reconnects,
    },
  )
  // When restarts started from this pane finish, re-reads the consumers' "old value" markers.
  const started = useRef(false)
  // Targets of the operation started from this pane. Once replaced by another operation, its
  // results are not shown.
  const [mine, setMine] = useState<readonly ChangeTarget[]>([])
  const own = changeQueue.items.some(({ target }) => mine.includes(target))
  const { remaining } = changeQueue
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-reads only once when finished
  useEffect(() => {
    if (!started.current || remaining > 0) return
    started.current = false
    usedBy?.refresh()
  }, [remaining])
  if (!usedBy || candidates.length === 0) return null

  const rowOf = ({ kind, name, uid, stale }: RestartCandidate): RestartRow => {
    const read = value?.found.get(uid) ?? null
    const object = read?.kind === "read" ? read.object : null
    const blocked =
      read?.kind !== "read"
        ? read?.code === 404
          ? DELETED
          : `Could not be read: ${brief(read?.error ?? "")}`
        : uidOf(object) !== uid
          ? REPLACED
          : restartBlocker(object)
    return {
      uid,
      kind: kind.kind,
      name,
      stale,
      pods: object === null ? null : podCounts(object).desired,
      strategy: object === null ? "" : strategyOf(object),
      notes: blocked === null ? restartNotes(object) : [],
      blocked,
      need: restartNeed(kind),
    }
  }
  // Keeps previous rows and buttons while re-reading (removing the pressed button along with them
  // would lose focus).
  const rows = value ? candidates.map(rowOf) : null
  const picked =
    choice ??
    new Set(candidates.flatMap(({ uid, stale }) => (stale ? [uid] : [])))
  const close = () => {
    setChoice(null)
    closeWork()
  }
  return {
    title: "Restart workloads",
    dirty: false,
    result: own
      ? {
          ...restartResult(changeQueue.items),
          ...(remaining === 0 && { onDismiss: () => setMine([]) }),
        }
      : null,
    discard: () => setChoice(null),
    rows,
    picked,
    onPick: (uid, on) => {
      const next = new Set(picked)
      if (on) next.add(uid)
      else next.delete(uid)
      setChoice(next)
    },
    readOnly,
    loading,
    progress,
    blocked: changeQueue.busy ?? (loading ? "Reading the workloads" : null),
    questionOf: (chosen) =>
      chosen.length === 1
        ? changeQuestion({
            action: "Restart",
            kind: chosen[0].kind.toLowerCase(),
            name: chosen[0].name,
            namespace: target.namespace,
            connection: connectionName,
          })
        : `Restart ${plural(chosen.length, "workload")} in namespace ${target.namespace} on ${connectionName}?`,
    onConfirm: (chosen) => {
      const batch = {
        id: `restart-${chosen[0]?.uid}-${Date.now()}`,
        label: `Restart ${plural(chosen.length, "workload")}`,
      }
      const changes = candidates
        .filter(({ uid }) => chosen.some((row) => row.uid === uid))
        .map(({ kind, name, uid }): QueuedChange => {
          const to = { kind, namespace: target.namespace, name, uid }
          return {
            target: to,
            done: "Restarted",
            send: () =>
              api.changeObject(connectionId, to, {
                ...restartChange(new Date().toISOString()),
                batch,
              }),
            follow: followRestart(api, connectionId, to),
          }
        })
      if (
        changes.length === 0 ||
        !changeQueue.start(changes, {
          stopOnFailure: true,
          label: batch.label,
        })
      )
        return
      started.current = true
      setMine(changes.map(({ target }) => target))
      onSent("restartUsers")
      close()
    },
    onReadAgain: refresh,
    onCancel: close,
  }
}
