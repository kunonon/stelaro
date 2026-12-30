import { useEffect, useRef, useState } from "react"
import { localMinute } from "@/adapter/in/components/schedule-time"
import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import { managerNotes } from "@/adapter/in/hooks/useManagedBy"
import { useObjectChange } from "@/adapter/in/hooks/useObjectChange"
import { type ResultLine, SENDING } from "@/domain/change"
import { changeQuestion } from "@/domain/change-question"
import type { CreateStart } from "@/domain/create-start"
import {
  isSuspended,
  resumeCronNotes,
  suspendBlocker,
  suspendChange,
  suspendLine,
  suspendNotes,
} from "@/domain/cron-schedule"
import { CRON_JOB_KIND, jobEnd, RUN_JOB_FIELDS } from "@/domain/cronjob-runs"
import { errorText } from "@/domain/error-text"
import { cronOwnerOf } from "@/domain/job-cleanup"
import {
  type JobOwner,
  type RunningJobs,
  startFromCronJob,
  startFromJob,
} from "@/domain/job-start"
import { uidOf } from "@/domain/overview"
import { isSameKind } from "@/domain/resource"
import { JOB_KIND } from "@/domain/workload-events"

type Id = "run-now" | "suspend"

const SUFFIX_LETTERS = "bcdfghjklmnpqrstvwxz2456789"
const suffix = () =>
  Array.from(
    { length: 5 },
    () => SUFFIX_LETTERS[Math.floor(Math.random() * SUFFIX_LETTERS.length)],
  ).join("")

const when = (at: number) => `${localMinute(at)} local time`

// Manual run, suspend and resume of a CronJob, and running a finished Job again. All placed in the
// heading.
// Running goes as far as re-reading the object after the press, building the body and opening the
// create screen. The flow is the same as useWorkloadActions.
export function useCronJobActions(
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
  } = context
  const uid = uidOf(object)
  const own = useObjectChange(context)
  const { change } = own
  // The object read just before asking
  const [asking, setAsking] = useState<unknown>(null)
  const [checking, setChecking] = useState<Id | null>(null)
  // Why it was not sent, and the operation
  const [note, setNote] = useState<{ id: Id; line: ResultLine } | null>(null)
  // A number advanced on every press. Old reads arriving later do not raise a question or the
  // create screen.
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
  const suspended = isSuspended(object)
  // Someone else suspended or resumed it while asking. Do not silently flip the direction of the
  // question.
  if (asking !== null && isSuspended(asking) !== suspended) setAsking(null)

  const isCronJob = isSameKind(target.kind, CRON_JOB_KIND)
  const isFinishedJob =
    isSameKind(target.kind, JOB_KIND) && jobEnd(object) !== null
  if (!isCronJob && !isFinishedJob) return []
  const kind = isCronJob ? "cronjob" : "job"

  // Re-reads the object before proceeding. next returns either the reason not to send or the
  // continuation.
  const check = async (
    id: Id,
    next: (object: unknown) => Promise<string | (() => void)>,
  ) => {
    const current = ++round.current
    setNote(null)
    setAsking(null)
    setChecking(id)
    let line: ResultLine | null = null
    let go: (() => void) | null = null
    try {
      const found = await own.read()
      if ("gone" in found) line = { tone: "failed", text: found.gone }
      else {
        const step = await next(found.object)
        if (typeof step === "string") line = { tone: "note", text: step }
        else go = step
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
    setNote(line && { id, line })
    go?.()
  }

  const { namespace } = target
  const readJobs = async (): Promise<RunningJobs> => {
    try {
      const jobs = await api.readObjects(connectionId, JOB_KIND, {
        namespace: namespace ?? undefined,
        fields: RUN_JOB_FIELDS,
      })
      return jobs.kind === "read"
        ? { table: jobs.table }
        : { error: jobs.error }
    } catch (cause) {
      return { error: errorText(cause) }
    }
  }
  const ownerOf = async (job: unknown): Promise<JobOwner> => {
    const owner = cronOwnerOf(job)
    if (!owner) return { kind: "none" }
    const { name } = owner
    try {
      const read = await api.readObject(connectionId, {
        kind: CRON_JOB_KIND,
        namespace,
        name,
      })
      if (read.kind === "refused")
        return read.code === 404
          ? { kind: "gone", name }
          : { kind: "unread", name, error: read.error }
      return uidOf(read.object) === owner.uid
        ? { kind: "current", cronJob: read.object, jobs: await readJobs() }
        : { kind: "gone", name }
    } catch (cause) {
      return { kind: "unread", name, error: errorText(cause) }
    }
  }
  // Open with the latest openTool, so that it asks about a half-written tool opened while waiting
  const openCreate = (start: CreateStart) => () =>
    latest.current.openTool({ kind: "create", resource: JOB_KIND, start })

  const reading = checking
    ? "Checking the current state"
    : uid
      ? null
      : readError
        ? `This ${kind} could not be read`
        : `This ${kind} has not been read yet`
  const resultOf = (id: Id): DetailAction["result"] => {
    if (checking === id)
      return { tone: "progress", text: "Checking the current state…" }
    if (note?.id === id) return { ...note.line, onDismiss: () => setNote(null) }
    if (id !== "suspend" || checking || note || asking || !change.line)
      return null
    return {
      ...change.line,
      ...(change.checkAgain && { onCheckAgain: change.checkAgain }),
      ...(!change.sending && { onDismiss: change.dismiss }),
    }
  }
  const shared = {
    group: "change",
    primary: true,
    changes: true,
    withdraw,
  } as const
  const run = {
    ...shared,
    id: "run-now",
    needs: {
      verb: "create",
      on: { group: JOB_KIND.group, plural: JOB_KIND.plural },
    },
    disabled: reading,
    result: resultOf("run-now"),
  } satisfies Partial<DetailAction>
  if (!isCronJob)
    return [
      {
        ...run,
        label: "Run again…",
        select: () =>
          void check("run-now", async (job) =>
            jobEnd(job) === null
              ? "This job is running again. Wait until it finishes."
              : openCreate(
                  startFromJob(job, {
                    suffix: suffix(),
                    owner: await ownerOf(job),
                    unsaved: editing,
                  }),
                ),
          ),
      },
    ]

  const suspend = !(asking === null ? suspended : isSuspended(asking))
  return [
    {
      ...run,
      label: "Run now…",
      select: () =>
        void check("run-now", async (cronJob) =>
          openCreate(
            startFromCronJob(cronJob, {
              suffix: suffix(),
              jobs: await readJobs(),
              unsaved: editing,
            }),
          ),
        ),
    },
    {
      ...shared,
      id: "suspend",
      label: suspended ? "Resume" : "Suspend",
      needs: { verb: "patch" },
      disabled: editing
        ? "Save or revert your edits first"
        : change.sending || context.busy
          ? SENDING
          : reading,
      pending: change.sending
        ? "The change is still being sent, and its result will not be shown here if you leave."
        : null,
      result: resultOf("suspend"),
      select: () =>
        void check("suspend", async (cronJob) => {
          const reason = suspendBlocker(cronJob, !suspended)
          return reason ?? (() => setAsking(cronJob))
        }),
      question:
        asking === null || uidOf(asking) !== uid
          ? null
          : {
              question: changeQuestion({
                action: suspend ? "Suspend" : "Resume",
                kind,
                name: target.name,
                namespace,
                connection: connectionName,
              }),
              notes: [
                ...(suspend
                  ? suspendNotes(asking)
                  : resumeCronNotes(asking, Date.now(), when)),
                ...managerNotes(managedBy),
              ],
              cancel: "Cancel",
              onCancel: withdraw,
              confirm: suspend ? "Suspend cronjob" : "Resume cronjob",
              onConfirm: () => {
                withdraw()
                own.send(
                  suspend
                    ? { doing: "Suspending", done: "Suspended" }
                    : { doing: "Resuming", done: "Resumed" },
                  () =>
                    api.changeObject(
                      connectionId,
                      { ...target, uid },
                      suspendChange(suspend),
                    ),
                  (now) => suspendLine(now, suspend),
                  (now) => suspendBlocker(now, suspend),
                )
              },
            },
    },
  ]
}
