// Collects the facts Kubernetes reported about a not-ready Pod. Causes are not guessed. Every item
// comes from Pod status, a Condition, a container state or an event.
import { cellText, sortRows, sortValue } from "@/domain/columns"
import { isRecord, list, record, text } from "@/domain/json"
import { type RunTimes, ranFor, runTimesOf } from "@/domain/overview"
import {
  type PodHealth,
  podHealth,
  type ResourceTable,
} from "@/domain/resource"

// One line for why it is not working. summary leaves out Pod names and times so it can also be the
// key that groups Pods with the same reason.
export interface PodReason {
  summary: string
  detail: string
  // Where summary was taken from.
  source: PodFact["source"] | "container status"
  health: PodHealth
}

// One finished run of a container.
export interface ContainerRun {
  // "Exit code 137 (OOMKilled), signal 9"
  exit: string
  times: RunTimes
  message: string
}

export interface TroubledContainer {
  // The name used when selecting it in the Logs tab.
  name: string
  role: "init" | "sidecar" | "container"
  // "Waiting (ImagePullBackOff)", "Running, not ready", "Terminated"
  state: string
  health: PodHealth
  // The full waiting reason, as the API server returned it.
  message: string
  // Whether it is running now.
  running: boolean
  // When the running container started. Empty if unknown.
  startedAt: string
  // If the current state is terminated, that run.
  run: ContainerRun | null
  // The previous finished run (lastState) of a waiting or running container.
  lastRun: ContainerRun | null
  // Settings of probes whose failure events reported. label is "Liveness probe".
  probes: { label: string; settings: string }[]
}

export interface PodFact {
  text: string
  message: string
  source: "Pod status" | "Pod condition"
  // Whether the Condition has neither reason nor message.
  unexplained: boolean
}

export interface PodWarning {
  key: string
  // The elapsed time the API server returned (5m). The value at read time.
  lastSeen: string
  reason: string
  container: string
  message: string
}

export interface PodTrouble {
  reason: PodReason
  // Reasons about the whole Pod.
  facts: PodFact[]
  // The name of the Pod's Node, added when a Condition has no reason. Empty if not needed.
  node: string
  containers: TroubledContainer[]
  // Containers merely waiting for init containers to finish.
  waitingForInit: string[]
  // Newest first. Up to WARNING_LIMIT.
  warnings: PodWarning[]
  // Number omitted by the limit.
  moreWarnings: number
  // Whether neither the Pod nor events have a reason. False while events are not loaded and when
  // unreadable.
  noReason: boolean
}

export const WARNING_LIMIT = 10

const statusOf = (pod: unknown) => record(record(pod).status)

const conditionOf = (pod: unknown, type: string) =>
  list(statusOf(pod).conditions)
    .filter(isRecord)
    .find((condition) => condition.type === type)

// Whether the Pod is not ready. Excludes successfully finished and terminating Pods.
export function isPodNotReady(pod: unknown): boolean {
  return (
    isRecord(pod) &&
    conditionOf(pod, "Ready")?.status !== "True" &&
    statusOf(pod).phase !== "Succeeded" &&
    !record(pod.metadata).deletionTimestamp
  )
}

function runOf(terminated: unknown): ContainerRun | null {
  if (!isRecord(terminated)) return null
  const { exitCode, signal } = terminated
  const reason = text(terminated.reason)
  const code = typeof exitCode === "number" ? `Exit code ${exitCode}` : "Ended"
  return {
    exit: [
      reason ? `${code} (${reason})` : code,
      ...(typeof signal === "number" && signal !== 0
        ? [`signal ${signal}`]
        : []),
    ].join(", "),
    times: runTimesOf(terminated),
    message: text(terminated.message).trim(),
  }
}

// The Status of a finished container. Without a reason, the same form as kubectl get pods
// (ExitCode:137, Signal:9). Exit code 137 is not decided to be out of memory.
function endedStatus(terminated: Record<string, unknown>): string {
  const reason = text(terminated.reason)
  if (reason) return reason
  if (typeof terminated.signal === "number" && terminated.signal !== 0)
    return `Signal:${terminated.signal}`
  return terminated.exitCode === 0
    ? "Completed"
    : `ExitCode:${terminated.exitCode ?? "unknown"}`
}

interface UnreadyContainer extends Omit<TroubledContainer, "probes"> {
  // Text equivalent to Status of kubectl get pods.
  status: string
}

export const PROBE_FIELDS = {
  Liveness: "livenessProbe",
  Readiness: "readinessProbe",
  Startup: "startupProbe",
} as const

// Returns not-ready containers, init containers first. Successfully finished init containers and
// ephemeral containers, which do not affect Pod readiness, are excluded. A Pod not yet scheduled
// has no statuses, so it is empty.
function unreadyContainers(pod: unknown): {
  containers: UnreadyContainer[]
  waitingForInit: string[]
} {
  const spec = record(record(pod).spec)
  const status = statusOf(pod)
  const sidecars = list(spec.initContainers)
    .filter(isRecord)
    .filter((container) => container.restartPolicy === "Always")
    .map((container) => container.name)
  // Even after all init containers finish, a regular container's reason stays PodInitializing while
  // the image is pulled and the container created. It also remains in Pods where an init container
  // failed (phase Failed). Neither is written as waiting for init containers.
  const initializing =
    conditionOf(pod, "Initialized")?.status !== "True" &&
    status.phase !== "Failed"
  const waitingForInit: string[] = []
  const collect = (key: string, init: boolean) =>
    list(status[key])
      .filter(isRecord)
      .filter((entry) => entry.ready !== true)
      .flatMap((entry): UnreadyContainer[] => {
        const name = text(entry.name)
        const state = record(entry.state)
        const role = !init
          ? "container"
          : sidecars.includes(name)
            ? "sidecar"
            : "init"
        const lastRun = runOf(record(entry.lastState).terminated)
        if (isRecord(state.terminated)) {
          if (role === "init" && state.terminated.exitCode === 0) return []
          const ended = endedStatus(state.terminated)
          return [
            {
              name,
              role,
              status: ended,
              state: "Terminated",
              health: podHealth(ended, ""),
              message: "",
              running: false,
              startedAt: "",
              run: runOf(state.terminated),
              lastRun: null,
            },
          ]
        }
        if (isRecord(state.running)) {
          return [
            {
              name,
              role,
              status: "Running",
              // An ordinary init container is waited on to finish and has no readiness state.
              state: role === "init" ? "Running" : "Running, not ready",
              health: "progressing",
              message: "",
              running: true,
              startedAt: runTimesOf(state.running).startedAt,
              run: null,
              lastRun,
            },
          ]
        }
        const waiting = record(state.waiting)
        const reason = text(waiting.reason)
        // Containers merely waiting their turn. Those with a previous run (such as after a
        // whole-Pod restart) are kept to show that run.
        if (initializing && reason === "PodInitializing" && !lastRun) {
          waitingForInit.push(name)
          return []
        }
        return [
          {
            name,
            role,
            status: reason || "Waiting",
            state: reason ? `Waiting (${reason})` : "Waiting",
            health: podHealth(reason, ""),
            message: text(waiting.message).trim(),
            running: false,
            startedAt: "",
            run: null,
            lastRun,
          },
        ]
      })
  const containers = [
    ...collect("initContainerStatuses", true),
    ...collect("containerStatuses", false),
  ]
  return { containers, waitingForInit }
}

// The container chosen as the reason for not being ready. Grouping by cause (pod-cause.ts) picks
// the same one.
export function blockingContainer(pod: unknown) {
  const { containers, waitingForInit } = unreadyContainers(pod)
  // Failing ones are picked first. Successfully finished containers are not picked as the reason.
  const blocking =
    containers.find(({ health }) => health === "failing") ??
    containers.find(({ health }) => health !== "done")
  return { blocking, waitingForInit }
}

// "Ready is False (ReadinessGatesNotReady)". With neither reason nor message, writes that only the
// value is known.
function conditionText(condition: Record<string, unknown>): string {
  const value = `${text(condition.type)} is ${text(condition.status) || "Unknown"}`
  const reason = text(condition.reason)
  if (reason) return `${value} (${reason})`
  return condition.message ? value : `${value}. No reason was given.`
}

const containerLabel = ({ name, role }: UnreadyContainer) =>
  role === "init" ? `init container ${name}` : `container ${name}`

// Makes the reason for not being ready one line. Null for ready, successfully finished and
// terminating Pods. The same rules are used when grouping a workload's Pods by reason.
export function podReason(pod: unknown): PodReason | null {
  if (!isPodNotReady(pod)) return null
  const status = statusOf(pod)
  const reason = text(status.reason)
  const message = text(status.message).trim()
  if (reason || message) {
    return {
      summary: reason || text(status.phase) || "Unknown",
      detail: message,
      source: "Pod status",
      health: status.phase === "Failed" ? "failing" : podHealth(reason, ""),
    }
  }
  const scheduled = conditionOf(pod, "PodScheduled")
  if (scheduled && scheduled.status !== "True") {
    const why = text(scheduled.reason)
    return {
      summary: why ? `Pending (${why})` : "Pending",
      detail: text(scheduled.message).trim(),
      source: "Pod condition",
      health: "progressing",
    }
  }
  const { blocking, waitingForInit } = blockingContainer(pod)
  if (blocking) {
    const run =
      blocking.run ??
      (blocking.status === "CrashLoopBackOff" ? blocking.lastRun : null)
    const ran = run && ranFor(run.times)
    return {
      summary:
        blocking.status === "Running"
          ? `Running, ${containerLabel(blocking)} is not ${blocking.role === "init" ? "finished" : "ready"}`
          : `${blocking.status} in ${containerLabel(blocking)}`,
      detail: run
        ? `${run.exit}${ran ? `, ran for ${ran}` : ""}`
        : blocking.message,
      source: "container status",
      health: blocking.health,
    }
  }
  const health = status.phase === "Failed" ? "failing" : "progressing"
  if (waitingForInit.length > 0)
    return {
      summary: "PodInitializing",
      detail: "",
      source: "container status",
      health,
    }
  const ready = conditionOf(pod, "Ready")
  return ready
    ? {
        summary: conditionText(ready),
        detail: text(ready.message).trim(),
        source: "Pod condition",
        health,
      }
    : {
        summary: text(status.phase) || "Unknown",
        detail: "",
        source: "Pod status",
        health,
      }
}

// Ready reasons that only say the same as the container rows.
const REPEATS_CONTAINERS = ["ContainersNotReady", "PodFailed"]

function podFacts(pod: unknown, repeated: boolean): PodFact[] {
  const status = statusOf(pod)
  const reason = text(status.reason)
  const message = text(status.message).trim()
  const conditions = ["PodScheduled", "Ready"].flatMap((type) => {
    const condition = conditionOf(pod, type)
    if (!condition || condition.status === "True") return []
    if (repeated && REPEATS_CONTAINERS.includes(text(condition.reason)))
      return []
    return [
      {
        text: conditionText(condition),
        message: text(condition.message).trim(),
        source: "Pod condition" as const,
        unexplained: !condition.reason && !condition.message,
      },
    ]
  })
  return reason || message
    ? [
        {
          text: reason || text(status.phase) || "Unknown",
          message,
          source: "Pod status",
          unexplained: false,
        },
        ...conditions,
      ]
    : conditions
}

// The app in "spec.containers{app}".
const SUBOBJECT = /^spec\.\w+\{(.+)\}$/
const PROBE_FAILURE = /^(Liveness|Readiness|Startup) probe (?:failed|errored)/

// Warning events, newest first. Usable for other than Pods.
export function warningsOf(pod: unknown, events: ResourceTable): PodWarning[] {
  const scheduled = conditionOf(pod, "PodScheduled")?.status === "True"
  const rows = events.rows.filter(
    (row) =>
      cellText(events, row, "Type") === "Warning" &&
      // A resolved failure left after placement was decided.
      !(scheduled && cellText(events, row, "Reason") === "FailedScheduling"),
  )
  const seen = new Set<string>()
  // Last Seen is elapsed time, so the smaller the newer.
  return sortRows(
    rows,
    (row) => sortValue(cellText(events, row, "Last Seen")),
    false,
  ).flatMap((row) => {
    const subobject = cellText(events, row, "Subobject")
    const reason = cellText(events, row, "Reason")
    const message = cellText(events, row, "Message").trim()
    // Different messages are kept even with the same reason. Image pull failures deliver the
    // registry response and "Error: ImagePullBackOff" under the same Failed, and all 3 probe
    // failures arrive as Unhealthy.
    const key = JSON.stringify([reason, subobject, message])
    if (seen.has(key)) return []
    seen.add(key)
    return [
      {
        key,
        lastSeen: cellText(events, row, "Last Seen"),
        reason,
        container: SUBOBJECT.exec(subobject)?.[1] ?? "",
        message,
      },
    ]
  })
}

// Probe settings. Field names are the API names so they can be searched in the manifest, and
// omitted values are filled with API defaults. httpHeaders can contain authentication values, so
// values are not shown.
export function probeSettings(probe: Record<string, unknown>): string {
  const http = record(probe.httpGet)
  const socket = record(probe.tcpSocket)
  const grpc = record(probe.grpc)
  const value = (from: Record<string, unknown>, key: string) =>
    typeof from[key] === "number" ? String(from[key]) : text(from[key])
  const action = isRecord(probe.exec)
    ? `exec [${list(probe.exec.command).map(text).join(" ")}]`
    : isRecord(probe.httpGet)
      ? `httpGet ${(text(http.scheme) || "HTTP").toLowerCase()}://${text(http.host)}:${value(http, "port")}${text(http.path) || "/"}`
      : isRecord(probe.tcpSocket)
        ? `tcpSocket ${text(socket.host)}:${value(socket, "port")}`
        : isRecord(probe.grpc)
          ? `grpc :${value(grpc, "port")} ${text(grpc.service)}`.trim()
          : ""
  const number = (key: string, fallback: number) => {
    const found = probe[key]
    return `${key} ${typeof found === "number" ? found : fallback}`
  }
  return [
    ...(action ? [action] : []),
    ...(list(http.httpHeaders).length > 0 ? ["httpHeaders not shown"] : []),
    number("initialDelaySeconds", 0),
    number("periodSeconds", 10),
    number("timeoutSeconds", 1),
    number("successThreshold", 1),
    number("failureThreshold", 3),
  ].join(", ")
}

// Looks up, per container, the settings of probes whose failure was reported.
function failedProbes(
  pod: unknown,
  warnings: PodWarning[],
  container: string,
): TroubledContainer["probes"] {
  const spec = record(record(pod).spec)
  const definition = [
    ...list(spec.initContainers),
    ...list(spec.containers),
  ].find((entry) => record(entry).name === container)
  const failed = new Set(
    warnings
      .filter((warning) => warning.container === container)
      .map(({ message }) => PROBE_FAILURE.exec(message)?.[1]),
  )
  return (["Startup", "Liveness", "Readiness"] as const).flatMap((kind) => {
    const probe = record(definition)[PROBE_FIELDS[kind]]
    return failed.has(kind) && isRecord(probe)
      ? [{ label: `${kind} probe`, settings: probeSettings(probe) }]
      : []
  })
}

// What goes in the section on why it is not ready. Null for ready, successfully finished and
// terminating Pods. events is the Pod's events table (null until loaded). eventsError is why the
// last read failed; a previously read table may remain.
export function podTrouble(
  pod: unknown,
  events: ResourceTable | null,
  eventsError: string,
): PodTrouble | null {
  const reason = podReason(pod)
  if (!reason) return null
  const { containers, waitingForInit } = unreadyContainers(pod)
  const facts = podFacts(
    pod,
    containers.length > 0 ||
      waitingForInit.length > 0 ||
      text(statusOf(pod).reason) !== "",
  )
  const warnings = events ? warningsOf(pod, events) : []
  const reported =
    warnings.length > 0 ||
    waitingForInit.length > 0 ||
    facts.some(({ unexplained }) => !unexplained) ||
    containers.some(
      ({ status, run, lastRun }) =>
        run !== null ||
        lastRun !== null ||
        (status !== "Running" && status !== "Waiting"),
    )
  return {
    reason,
    facts,
    node: facts.some(({ unexplained }) => unexplained)
      ? text(record(record(pod).spec).nodeName)
      : "",
    containers: containers.map(({ status: _status, ...container }) => ({
      ...container,
      probes: failedProbes(pod, warnings, container.name),
    })),
    waitingForInit,
    warnings: warnings.slice(0, WARNING_LIMIT),
    moreWarnings: Math.max(0, warnings.length - WARNING_LIMIT),
    noReason: !reported && events !== null && eventsError === "",
  }
}
