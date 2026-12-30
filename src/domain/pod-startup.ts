// The progress from Pod creation to Ready. Times come only from the Pod body; stages overwritten
// and unknowable are not guessed but marked unknown.
import { cellText } from "@/domain/columns"
import { formatElapsed } from "@/domain/format"
import { isRecord, list, record, text } from "@/domain/json"
import { runTimesOf } from "@/domain/overview"
import type { ResourceTable } from "@/domain/resource"

export interface StartupStage {
  label: string
  // The container name if it is a container stage. Otherwise empty.
  container: string
  // UNIX milliseconds. Null if unknown. from of waiting is when waiting for the stage began.
  from: number | null
  to: number | null
  state: "done" | "waiting" | "unknown"
  // The current reason for waiting, why it cannot be decided for unknown.
  reason: string
}

export interface PodStartup {
  // Order: placement, init containers, main start, Ready. The last is always Ready.
  stages: StartupStage[]
  created: number
}

// Turns an API time into milliseconds. Null if absent or unreadable.
function timeOf(value: unknown): number | null {
  const time = Date.parse(text(value))
  return Number.isNaN(time) ? null : time
}

const conditionOf = (pod: unknown, type: string) =>
  record(
    list(record(record(pod).status).conditions).find(
      (condition) => record(condition).type === type,
    ),
  )

// Makes reason and message one line.
const reasonText = (value: Record<string, unknown>) =>
  [text(value.reason), text(value.message).trim()].filter(Boolean).join(": ")

const isSidecar = (container: unknown) =>
  record(container).restartPolicy === "Always"

const statusOf = (pod: unknown, key: string, name: string) =>
  record(
    list(record(record(pod).status)[key]).find(
      (status) => record(status).name === name,
    ),
  )

const restarted = (status: Record<string, unknown>) =>
  typeof status.restartCount === "number" && status.restartCount > 0

// When the current run started and finished. For finished Pods it remains in terminated.
function timesOf(status: Record<string, unknown>) {
  const { running, terminated } = record(status.state)
  const times = runTimesOf(running ?? terminated)
  return { started: timeOf(times.startedAt), ended: timeOf(times.finishedAt) }
}

export function startupOf(pod: unknown): PodStartup | null {
  const spec = record(record(pod).spec)
  const created = timeOf(record(record(pod).metadata).creationTimestamp)
  const containers = list(spec.containers).filter(isRecord)
  if (created === null || containers.length === 0) return null
  const status = record(record(pod).status)
  const finished = ["Succeeded", "Failed"].includes(text(status.phase))
  // For evicted Pods, the reason is only in the Pod status.
  const over = (reason: unknown) =>
    `the pod has finished${text(reason) ? ` (${text(reason)})` : ""}`
  const stages: StartupStage[] = []
  // When the previous stage finished. Null if not finished or unknown.
  let from: number | null = created
  const add = (
    label: string,
    container: string,
    stage: Pick<StartupStage, "to" | "state" | "reason"> &
      Partial<StartupStage>,
  ) => {
    const entry: StartupStage = { label, container, from, ...stage }
    // Stages of a finished Pod will not progress.
    if (finished && entry.state === "waiting") {
      entry.state = "unknown"
      entry.reason ||= over(status.reason)
    }
    // Times out of order (for static Pods, the API server copy is created later).
    if (entry.from !== null && entry.to !== null && entry.to < entry.from)
      Object.assign(entry, {
        to: null,
        state: "unknown",
        reason: "the recorded times are out of order",
      })
    stages.push(entry)
    return entry
  }

  const scheduled = conditionOf(pod, "PodScheduled")
  from = add(
    "Scheduling",
    "",
    scheduled.status === "True"
      ? {
          to: timeOf(scheduled.lastTransitionTime),
          state: "done",
          reason: "",
        }
      : { to: null, state: "waiting", reason: reasonText(scheduled) },
  ).to

  // The stage of one container. ends treats running until finish as one stage (ordinary init
  // containers).
  const stageOf = (
    key: string,
    label: string,
    name: string,
    ends: boolean,
  ): StartupStage => {
    const status = statusOf(pod, key, name)
    const { started, ended } = timesOf(status)
    if (restarted(status))
      return add(label, name, {
        from: null,
        to: null,
        state: "unknown",
        reason: "it restarted, so the first start is not recorded",
      })
    const reached = ends ? ended : started
    const { running, waiting, terminated } = record(status.state)
    if (reached !== null)
      return add(label, name, {
        ...(ends && { from: started }),
        to: reached,
        state: "done",
        reason:
          ends && record(terminated).exitCode !== 0
            ? `ended with exit code ${record(terminated).exitCode}`
            : "",
      })
    return add(label, name, {
      ...(running !== undefined && { from: started }),
      to: null,
      state: "waiting",
      reason: running !== undefined ? "running" : reasonText(record(waiting)),
    })
  }

  for (const container of list(spec.initContainers).filter(isRecord)) {
    const name = text(container.name)
    const sidecar = isSidecar(container)
    from = stageOf(
      "initContainerStatuses",
      `${sidecar ? "Start" : "Init"}: ${name}`,
      name,
      !sidecar,
    ).to
  }
  const starts = containers.map((container) => {
    const name = text(container.name)
    return stageOf("containerStatuses", `Start: ${name}`, name, false)
  })

  const last = starts.every(({ to }) => to !== null)
    ? Math.max(...starts.map(({ to }) => to ?? 0))
    : null
  from = last
  const ready = conditionOf(pod, "Ready")
  const readyAt = timeOf(ready.lastTransitionTime)
  const unknown = (reason: string) =>
    add("Ready", "", { to: null, state: "unknown", reason })
  const kept = [
    ...containers.map((container) => ["containerStatuses", container] as const),
    ...list(spec.initContainers)
      .filter(isSidecar)
      .map((container) => ["initContainerStatuses", container] as const),
  ]
  if (finished) unknown(over(status.reason || ready.reason))
  else if (
    kept.some(([key, container]) =>
      restarted(statusOf(pod, key, text(record(container).name))),
    )
  )
    unknown("a container restarted")
  else if (ready.status === "True")
    if (readyAt === null || last === null)
      unknown("the start of a container is not recorded")
    else add("Ready", "", { to: readyAt, state: "done", reason: "" })
  // The time Ready became False stays as it was when created. If after start, it became Ready once
  // and then left.
  else if (last !== null && readyAt !== null && readyAt > last)
    unknown("the pod was ready before and is not ready now")
  else
    add("Ready", "", { to: null, state: "waiting", reason: reasonText(ready) })
  return { stages, created }
}

// The summary shown in the heading. asOf is when the Pod was read.
export function startupSummary(
  { stages, created }: PodStartup,
  asOf: number,
): string {
  const { state, to, reason } = stages[stages.length - 1]
  return state === "done" && to !== null
    ? `Ready after ${formatElapsed(to - created)}`
    : state === "waiting"
      ? `Not ready yet, ${formatElapsed(asOf - created)} so far`
      : `Unknown, ${reason}`
}

// Writes the length from container start to Pod Ready as a sentence. When it cannot be decided,
// such as when a container restarted, writes why. Empty if the Pod could not be read.
export function readyWithinText(pod: unknown, container: string): string {
  const stages = startupOf(pod)?.stages ?? []
  const start = stages.find((stage) => stage.container === container)?.to
  const ready = stages[stages.length - 1]
  if (!ready) return ""
  return start != null && ready.to !== null && ready.to >= start
    ? `Pod ready within ${formatElapsed(ready.to - start)} of this container's start`
    : ready.state === "waiting"
      ? "The pod is not ready yet."
      : `The startup time can't be determined: ${ready.reason || "the start of this container is not recorded"}.`
}

const PULLED = /^Successfully pulled image .* in ([\d.]+(?:ms|[smh])[\d.msh]*)/
const SUBOBJECT = /^spec\.\w+\{(.+)\}$/

// Looks up the image pull time (15.981s) per container. Taken from kubelet event messages, so
// returns nothing after events disappear or when the message form differs. If pulled twice, the
// first readable one.
export function pullTimesOf(events: ResourceTable | null): Map<string, string> {
  const found = new Map<string, string>()
  if (!events) return found
  for (const row of events.rows) {
    if (cellText(events, row, "Reason") !== "Pulled") continue
    const name = SUBOBJECT.exec(cellText(events, row, "Subobject"))?.[1]
    const time = PULLED.exec(cellText(events, row, "Message"))?.[1]
    if (name && time && !found.has(name)) found.set(name, time)
  }
  return found
}
