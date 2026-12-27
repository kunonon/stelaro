import { useEffect, useMemo, useRef, useState } from "react"
import type { LogRequest } from "@/adapter/in/hooks/log-follow"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import type { DetailWorkFrame } from "@/adapter/in/hooks/useDetailWorks"
import { usePodLogs } from "@/adapter/in/hooks/usePodLogs"
import { useProgress } from "@/adapter/in/hooks/useProgress"
import {
  deploymentOrigin,
  type TemporaryPods,
} from "@/adapter/in/hooks/useTemporaryPods"
import { isOngoing, type ResultLine } from "@/domain/change"
import { changeQuestion } from "@/domain/change-question"
import { record, text } from "@/domain/json"
import { previousContainersOf } from "@/domain/overview"
import {
  type PodStartup,
  startupOf,
  startupSummary,
} from "@/domain/pod-startup"
import { podReason } from "@/domain/pod-trouble"
import { POD_KIND } from "@/domain/resource"
import { nameSuffix, temporaryPodName } from "@/domain/temporary-pod"
import { type TrialPod, trialPodOf } from "@/domain/trial-pod"

export interface TrialInput {
  connectionName: string
  temporaryPods: Pick<TemporaryPods, "create" | "removed">
}

interface Made {
  name: string
  uid: string
  containers: string[]
}

export interface TrialWork extends DetailWorkFrame {
  question: string
  trial: TrialPod | null
  readOnly: boolean
  // The reason it cannot start. null if none.
  blocked: string | null
  creating: boolean
  error: string
  onStart: () => void
  // Status of the created Pod. null if not created yet.
  made: {
    name: string
    // Deleted or gone.
    gone: boolean
    startup: (PodStartup & { asOf: number; summary: string }) | null
    containers: string[]
    container: string
    onContainerChange: (container: string) => void
    // Whether to read the previous run's logs (before the restart), or whether they can be read.
    previous: boolean
    previousAvailable: boolean
    onPreviousChange: (previous: boolean) => void
    logs: ReturnType<typeof usePodLogs>
  } | null
}

// Builds the watch lines from the startup stages. Elapsed time is not included (it keeps changing
// and reading could never stop).
function progressOf(pod: unknown): ResultLine {
  const { phase } = record(record(pod).status)
  const stages = startupOf(pod)?.stages ?? []
  const last = stages[stages.length - 1]
  const trouble = podReason(pod)
  const reason = [trouble?.summary, trouble?.detail].filter(Boolean).join(": ")
  if (phase === "Failed" || phase === "Succeeded")
    return {
      tone: phase === "Failed" ? "failed" : "note",
      text:
        phase === "Failed"
          ? "The trial pod failed"
          : "The trial pod finished. A Deployment would start it again",
      detail: reason || last?.reason || undefined,
    }
  if (last?.state === "done")
    return { tone: "done", text: "The trial pod is ready" }
  const waiting = stages.find(({ state }) => state !== "done")
  return {
    tone: "progress",
    text: `Waiting for the trial pod: ${waiting?.label ?? "Starting"}`,
    // The stage after a restart does not keep the current reason.
    detail:
      (waiting?.state === "waiting" && waiting.reason) ||
      reason ||
      waiting?.reason ||
      undefined,
  }
}

const GROUP = "trial"

// The work screen that creates one trial Pod from the template being edited. Deployment only.
export function useTrialWork(
  context: DetailContext & {
    trial: TrialInput
    onSent: (id: string) => void
  },
  open: boolean,
): TrialWork | null {
  const { api, connectionId, target, draft, trial } = context
  const namespace = target.namespace ?? ""
  const [suffix, setSuffix] = useState(() => nameSuffix())
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState("")
  const [made, setMade] = useState<Made | null>(null)
  const [seen, setSeen] = useState<{ object: unknown; readAt: number } | null>(
    null,
  )
  const [container, setContainer] = useState("")
  const [previousChosen, setPreviousChosen] = useState(false)
  const previousAvailable =
    seen !== null && previousContainersOf(seen.object).includes(container)
  const previous = previousChosen && previousAvailable
  const latest = useRef({ open })
  latest.current = { open }
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const name = temporaryPodName(target.name, "trial", suffix)
  const pod = useMemo(
    () => trialPodOf(draft.value, { name, namespace }),
    [draft.value, name, namespace],
  )

  const removed = made !== null && trial.temporaryPods.removed.has(made.uid)
  const [missing, setMissing] = useState(false)
  const gone = removed || missing
  const [dismissed, setDismissed] = useState(false)
  // Even after the screen is closed, the result lines appear in the pane.
  const progress = useProgress(
    context.active && made && !gone
      ? async () => {
          const outcome = await api.readObject(connectionId, {
            kind: POD_KIND,
            namespace,
            name: made.name,
          })
          if (outcome.kind === "refused" && outcome.code !== 404)
            throw outcome.error
          const object = outcome.kind === "read" ? outcome.object : null
          if (text(record(record(object).metadata).uid) !== made.uid) {
            setMissing(true)
            return null
          }
          setSeen({
            object,
            readAt: outcome.kind === "read" ? outcome.readAt : 0,
          })
          return object
        }
      : null,
    (object) =>
      object === null
        ? { tone: "note", text: "The trial pod is gone" }
        : progressOf(object),
    made?.uid,
  )
  // When reopened, read the changes that happened while it was closed.
  const { refresh } = progress
  useEffect(() => {
    if (!open) return
    setDismissed(false)
    refresh()
  }, [open, refresh])
  const request = useMemo<LogRequest | null>(
    () =>
      made && !gone && open && container
        ? {
            groups: [
              {
                key: GROUP,
                label: made.name,
                candidates: [
                  {
                    group: GROUP,
                    namespace,
                    pod: made.name,
                    uid: made.uid,
                    container,
                    isNew: false,
                    finished: false,
                  },
                ],
                total: 1,
                unit: "pods",
                truncated: false,
                overlap: 0,
              },
            ],
            selection: `${made.uid}/${container}/${previous}`,
            previous,
            nameOf: () => container,
          }
        : null,
    [made, gone, open, container, previous, namespace],
  )
  const logs = usePodLogs(api, connectionId, request, context.active)

  const { group, kind } = target.kind
  if (group !== "apps" || kind !== "Deployment" || context.object === null)
    return null

  const blocked = context.lost
    ? "This Deployment was deleted or created again."
    : draft.errors.length > 0
      ? "Fix the errors in the manifest first."
      : pod === null
        ? "The manifest has no containers in spec.template."
        : creating
          ? "Creating the trial pod…"
          : null

  const start = async () => {
    if (blocked || context.readOnly || pod === null) return
    setError("")
    setCreating(true)
    const created = await trial.temporaryPods.create(
      pod.manifest,
      {
        purpose: "trial",
        origin: deploymentOrigin(namespace, target.name),
        container: "",
      },
      () => mounted.current && latest.current.open,
    )
    if (!mounted.current) return
    setCreating(false)
    // The next one cannot be created with the same name.
    setSuffix(nameSuffix())
    if ("error" in created) {
      setError(created.error)
      return
    }
    setSeen(null)
    setMissing(false)
    setContainer(pod.containers[0])
    setPreviousChosen(false)
    setDismissed(false)
    context.onSent("trial")
    setMade({ name, uid: created.uid, containers: pod.containers })
  }

  const startup = seen && startupOf(seen.object)
  const asOf =
    startup && seen
      ? Math.max(
          seen.readAt,
          startup.created,
          ...startup.stages.flatMap(({ from, to }) => [from ?? 0, to ?? 0]),
        )
      : 0
  const line: ResultLine = removed
    ? { tone: "done", text: `The trial pod ${made.name} was deleted` }
    : missing
      ? {
          tone: "note",
          text: `The trial pod ${made?.name} is no longer in the cluster`,
        }
      : (progress.line ?? { tone: "progress", text: "Reading the trial pod" })
  return {
    title: "Try in a temporary pod",
    // The body being edited is in the YAML tab and remains after leaving this screen.
    dirty: false,
    discard: () => setError(""),
    result:
      made && !dismissed
        ? {
            ...line,
            ...(!gone && !isOngoing(line) && { onCheckAgain: refresh }),
            // The stages of a Pod that is gone are cleaned up along with the line.
            onDismiss: () => (gone ? setMade(null) : setDismissed(true)),
          }
        : null,
    question: changeQuestion({
      action: "Create",
      kind: "pod",
      name,
      namespace,
      connection: trial.connectionName,
    }),
    trial: pod,
    readOnly: context.readOnly,
    blocked,
    creating,
    error,
    onStart: () => void start(),
    made: made && {
      name: made.name,
      gone,
      startup: startup && {
        ...startup,
        asOf,
        summary: startupSummary(startup, asOf),
      },
      containers: made.containers,
      container,
      onContainerChange: setContainer,
      previous,
      previousAvailable,
      onPreviousChange: setPreviousChosen,
      logs,
    },
  }
}
