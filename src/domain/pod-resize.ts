// Value checks, caution sentences and progress for changing a running Pod's requests and limits
// without recreating it (pods/resize).
import type { ObjectChange, ResultLine } from "@/domain/change"
import { isRecord, list, record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import { isSameQuantity, parseQuantity } from "@/domain/quantity"
import { formatMemory } from "@/domain/usage"

type Kind = "requests" | "limits"
type Resource = "cpu" | "memory"
export type ResizeKey = `${Kind}.${Resource}`
// Values are kept as the text written in the manifest. Missing fields are empty.
export type ResizeValues = Record<ResizeKey, string>

export const RESIZE_KEYS: readonly ResizeKey[] = [
  "requests.cpu",
  "limits.cpu",
  "requests.memory",
  "limits.memory",
]
export const RESIZE_LABELS: Record<ResizeKey, string> = {
  "requests.cpu": "CPU requests",
  "limits.cpu": "CPU limits",
  "requests.memory": "Memory requests",
  "limits.memory": "Memory limits",
}

export interface ResizeContainer {
  name: string
  sidecar: boolean
  values: ResizeValues
}

// Text typed per container. Untouched fields are not included.
export type ResizeEdits = Record<string, Partial<ResizeValues>>

interface Change {
  container: string
  sidecar: boolean
  key: ResizeKey
  from: string
  to: string
}

const specOf = (pod: unknown) => record(record(pod).spec)
const statusOf = (pod: unknown) => record(record(pod).status)
const partsOf = (key: ResizeKey) => key.split(".") as [Kind, Resource]
const quantityOf = (value: unknown) =>
  typeof value === "number" ? String(value) : text(value)

const valuesOf = (resources: unknown): ResizeValues => {
  const at = (kind: Kind, resource: Resource) =>
    quantityOf(record(record(resources)[kind])[resource])
  return {
    "requests.cpu": at("requests", "cpu"),
    "limits.cpu": at("limits", "cpu"),
    "requests.memory": at("requests", "memory"),
    "limits.memory": at("limits", "memory"),
  }
}

// Containers whose amounts can be changed. Ordinary init containers that finish first and
// Debug-added containers cannot.
const resizable = (pod: unknown) => {
  const { containers, initContainers } = specOf(pod)
  return [
    ...list(containers).map((container) => ({ container, sidecar: false })),
    ...list(initContainers)
      .filter((container) => record(container).restartPolicy === "Always")
      .map((container) => ({ container, sidecar: true })),
  ].map(({ container, sidecar }) => ({ spec: record(container), sidecar }))
}

export const resizeContainers = (pod: unknown): ResizeContainer[] =>
  resizable(pod).map(({ spec, sidecar }) => ({
    name: text(spec.name),
    sidecar,
    values: valuesOf(spec.resources),
  }))

// Lists only values that differ from the current spec. Differences only in notation, like 0.5 and
// 500m, are not counted as changes.
function changesOf(pod: unknown, edits: ResizeEdits): Change[] {
  return resizeContainers(pod).flatMap(({ name, sidecar, values }) =>
    RESIZE_KEYS.flatMap((key) => {
      const from = values[key]
      const to = (edits[name]?.[key] ?? from).trim()
      return to === from || isSameQuantity(from, to)
        ? []
        : [{ container: name, sidecar, key, from, to }]
    }),
  )
}

// Values per container after applying the change.
const editedValues = (values: ResizeValues, typed?: Partial<ResizeValues>) =>
  Object.fromEntries(
    RESIZE_KEYS.map((key) => [key, (typed?.[key] ?? values[key]).trim()]),
  ) as ResizeValues

// QoS class. Same rules as Kubernetes ComputePodQOS. Not decided (null) when there are Pod-level
// resources.
function qosOf(pod: unknown, edits: ResizeEdits): string | null {
  const spec = specOf(pod)
  if (spec.resources) return null
  const containers = [...list(spec.containers), ...list(spec.initContainers)]
    .map(record)
    .map(({ name, resources }) =>
      editedValues(valuesOf(resources), edits[text(name)]),
    )
  // CPU is made an integer of millionths of a core so that decimal addition error does not give a
  // different value.
  const amount = (value: string, resource: Resource) =>
    Math.round((parseQuantity(value) ?? 0) * (resource === "cpu" ? 1e6 : 1))
  let bounded = true
  let any = false
  const total = { requests: [0, 0], limits: [0, 0] }
  for (const values of containers)
    (["cpu", "memory"] as const).forEach((resource, at) => {
      const limit = amount(values[`limits.${resource}`], resource)
      // Without requests, they become the same as limits.
      const request = values[`requests.${resource}`]
        ? amount(values[`requests.${resource}`], resource)
        : limit
      total.limits[at] += limit
      total.requests[at] += request
      if (limit === 0) bounded = false
      if (limit > 0 || request > 0) any = true
    })
  if (!any) return "BestEffort"
  return bounded && total.requests.every((sum, at) => sum === total.limits[at])
    ? "Guaranteed"
    : "Burstable"
}

// Reasons known to be rejected if sent. Those about one field carry container and key.
export interface ResizeProblem {
  text: string
  container?: string
  key?: ResizeKey
}

export function resizeProblems(
  pod: unknown,
  edits: ResizeEdits,
): ResizeProblem[] {
  const problems: ResizeProblem[] = []
  const wrong = new Set<string>()
  for (const { container, key, to } of changesOf(pod, edits)) {
    const amount = parseQuantity(to)
    const label = RESIZE_LABELS[key]
    const text =
      to === ""
        ? `${label} can't be removed from a running pod.`
        : amount === null || amount < 0
          ? `${label} must be a quantity, such as ${key.endsWith("cpu") ? "500m" : "256Mi"}.`
          : null
    if (text === null) continue
    problems.push({ text, container, key })
    wrong.add(container)
  }
  const changed = new Set(
    changesOf(pod, edits).map(({ container }) => container),
  )
  for (const { name, values } of resizeContainers(pod)) {
    if (!changed.has(name) || wrong.has(name)) continue
    const next = editedValues(values, edits[name])
    for (const resource of ["cpu", "memory"] as const) {
      const request = parseQuantity(next[`requests.${resource}`])
      const limit = parseQuantity(next[`limits.${resource}`])
      if (request !== null && limit !== null && request > limit) {
        const key = `requests.${resource}` as const
        problems.push({
          text: `${RESIZE_LABELS[key]} can't be higher than ${RESIZE_LABELS[`limits.${resource}`]}.`,
          container: name,
          key,
        })
      }
    }
  }
  if (problems.length > 0) return problems
  // Rejects only when the current class can be computed correctly. Otherwise leaves it to the API
  // server's answer.
  const now = qosOf(pod, {})
  const next = qosOf(pod, edits)
  return now !== null && now === statusOf(pod).qosClass && next !== now
    ? [
        {
          text: `These values change the QoS class from ${now} to ${next}. The cluster rejects a resize that changes it.`,
        },
      ]
    : []
}

export const isResizeChanged = (pod: unknown, edits: ResizeEdits) =>
  changesOf(pod, edits).length > 0

export interface ResizeNote {
  // Which container it happens to. undefined if about the whole Pod.
  container?: string
  text: string
}

// What happens. memoryUsed is the current memory usage per container (bytes). Unknown containers
// are not included.
export function resizeNotes(
  pod: unknown,
  edits: ResizeEdits,
  memoryUsed: ReadonlyMap<string, number>,
): ResizeNote[] {
  const changes = changesOf(pod, edits)
  const owner = controllerOf(pod)
  const notes: ResizeNote[] = [
    {
      text: owner
        ? `Only this pod changes. A pod that replaces it uses the values of ${owner.kind} ${owner.name} again.`
        : "Only this pod changes.",
    },
  ]
  for (const { spec } of resizable(pod)) {
    const name = text(spec.name)
    const own = changes.filter(({ container }) => container === name)
    if (own.length === 0) continue
    const restarting = [
      ...new Set(own.map(({ key }) => partsOf(key)[1])),
    ].filter((resource) =>
      list(spec.resizePolicy).some(
        (policy) =>
          record(policy).resourceName === resource &&
          record(policy).restartPolicy === "RestartContainer",
      ),
    )
    if (restarting.length > 0)
      notes.push({
        container: name,
        text: `Container ${name} restarts. Its resize policy for ${restarting.join(" and ")} is RestartContainer.`,
      })
    else
      notes.push({
        container: name,
        text: `Container ${name} keeps running.${
          own.some(({ key }) => key.startsWith("limits"))
            ? " The application may not use the new limit until it restarts."
            : ""
        }`,
      })
    const lowered = own.find(
      ({ key, from, to }) =>
        key === "limits.memory" &&
        // Adding a limit to a container without one is the same as lowering it.
        (from === "" ||
          Number(parseQuantity(to)) < Number(parseQuantity(from))),
    )
    if (lowered && !restarting.includes("memory")) {
      const used = memoryUsed.get(name)
      const limit = parseQuantity(lowered.to)
      notes.push({
        container: name,
        text:
          used !== undefined && limit !== null && used > limit
            ? `Container ${name} uses ${formatMemory(used)} of memory, which is more than the new limit. The resize can stay in progress until the usage goes down.`
            : `If container ${name} uses more memory than the new limit, the resize can stay in progress.`,
      })
    }
  }
  if (changes.some(({ key }) => key.startsWith("requests")))
    notes.push({
      text: "Autoscalers use requests. One of them can react to this change, or set other values.",
    })
  return notes
}

// The change to send. Contains only changed values.
export function resizeChange(pod: unknown, edits: ResizeEdits): ObjectChange {
  const changes = changesOf(pod, edits)
  const group = (sidecar: boolean) => {
    const resources = new Map<string, Partial<Record<Kind, object>>>()
    for (const { container, key, to } of changes.filter(
      (change) => change.sidecar === sidecar,
    )) {
      const [kind, resource] = partsOf(key)
      const entry = resources.get(container) ?? {}
      entry[kind] = { ...entry[kind], [resource]: to }
      resources.set(container, entry)
    }
    return [...resources].map(([name, resources]) => ({ name, resources }))
  }
  const containers = group(false)
  const initContainers = group(true)
  return {
    subresource: "resize",
    patch: {
      type: "strategic",
      body: {
        spec: {
          ...(containers.length > 0 && { containers }),
          ...(initContainers.length > 0 && { initContainers }),
        },
      },
    },
  }
}

// Whether, in the now Pod, a value edits changes differs from the value before (from) or after (to)
// the change.
const differs = (
  pod: unknown,
  now: unknown,
  edits: ResizeEdits,
  side: "from" | "to",
): boolean => {
  const current = new Map(
    resizeContainers(now).map(({ name, values }) => [name, values]),
  )
  return changesOf(pod, edits).some((change) => {
    const value = current.get(change.container)?.[change.key]
    return value !== change[side] && !isSameQuantity(value, change[side])
  })
}

// Whether a value being changed was changed elsewhere after being shown. pod is the Pod as shown,
// now the Pod right before sending.
export const isResizeStale = (
  pod: unknown,
  now: unknown,
  edits: ResizeEdits,
): boolean => differs(pod, now, edits, "from")

// Why it cannot be pressed. Null if it can.
export function resizeBlocker(pod: unknown): string | null {
  const metadata = record(record(pod).metadata)
  if (metadata.deletionTimestamp) return "The pod is being deleted"
  if (["Succeeded", "Failed"].includes(text(statusOf(pod).phase)))
    return "The pod has finished"
  if (record(metadata.annotations)["kubernetes.io/config.mirror"])
    return "The kubelet manages this pod from a file on the node"
  return record(specOf(pod).os).name === "windows"
    ? "Windows pods can't be resized"
    : null
}

export interface ResizeState {
  // waiting: the spec and actual values differ but the kubelet has not reported anything yet.
  phase: "settled" | "waiting" | "deferred" | "infeasible" | "inProgress"
  // The reason sentence the API server returned.
  message: string
  // For fields where a value different from the spec is in effect, the value in effect. Per
  // container name.
  inUse: ReadonlyMap<string, Partial<ResizeValues>>
}

// Containers without resources in status (not running and so on) have unknown values in effect, so
// they are not compared.
function valuesInUse(pod: unknown): Map<string, Partial<ResizeValues>> {
  const status = statusOf(pod)
  const statuses = [
    ...list(status.containerStatuses),
    ...list(status.initContainerStatuses),
  ].map(record)
  const found = new Map<string, Partial<ResizeValues>>()
  for (const { name, values } of resizeContainers(pod)) {
    const own = statuses.find((entry) => entry.name === name)
    if (!own || !isRecord(own.resources) || !record(own.state).running) continue
    const actual = valuesOf(own.resources)
    const different = RESIZE_KEYS.filter(
      (key) =>
        actual[key] !== values[key] &&
        !isSameQuantity(actual[key], values[key]),
    )
    if (different.length > 0)
      found.set(
        name,
        Object.fromEntries(
          different.map((key) => [key, actual[key] || "not set"]),
        ),
      )
  }
  return found
}

export function resizeState(pod: unknown): ResizeState {
  const conditions = list(statusOf(pod).conditions).map(record)
  const active = (type: string) =>
    conditions.find(
      (condition) => condition.type === type && condition.status === "True",
    )
  const inUse = valuesInUse(pod)
  const pending = active("PodResizePending")
  const applying = active("PodResizeInProgress")
  const message = text((pending ?? applying)?.message).trim()
  return {
    phase: pending
      ? pending.reason === "Infeasible"
        ? "infeasible"
        : "deferred"
      : applying
        ? "inProgress"
        : inUse.size > 0
          ? "waiting"
          : "settled",
    message,
    inUse,
  }
}

const PHASES: Record<Exclude<ResizeState["phase"], "settled">, string> = {
  waiting: "The new requests and limits are not in use yet",
  deferred: "Deferred: the node has no room for the new values now",
  infeasible: "Infeasible: this node can't fit the new values",
  inProgress: "Resize in progress",
}

// The sentence for a stalled Resize shown in the Resources section, including ones started with
// other tools. Null if none.
export function resizeNotice(pod: unknown): string | null {
  const { phase, message } = resizeState(pod)
  return phase === "settled"
    ? null
    : `${PHASES[phase]}.${message ? ` ${message}` : ""}`
}

// The short sentence kept in the Resources heading. resizeNotice shows the full reason.
export function resizeHeading(pod: unknown): {
  summary?: string
  problem?: string
} {
  const { phase } = resizeState(pod)
  if (phase === "settled") return {}
  return phase === "infeasible"
    ? { problem: "Resize infeasible" }
    : { summary: PHASES[phase] }
}

// What the kubelet reported about Resize.
const reportedOf = (pod: unknown) =>
  JSON.stringify(
    list(statusOf(pod).conditions)
      .map(record)
      .filter(({ type }) => text(type).startsWith("PodResize"))
      .map(({ type, status, reason, message, lastTransitionTime }) => [
        type,
        status,
        reason,
        message,
        lastTransitionTime,
      ]),
  )

// The progress line after sending. before is the Pod shown before sending, edits are the values
// sent.
export function resizeLine(
  pod: unknown,
  before: unknown = pod,
  edits: ResizeEdits = {},
): ResultLine {
  // A value changed again by someone else is not reported as your change being done.
  if (differs(before, pod, edits, "to"))
    return {
      tone: "note",
      text: "The requests or limits were changed again after this resize",
    }
  if (["Succeeded", "Failed"].includes(text(statusOf(pod).phase)))
    return { tone: "note", text: "The pod finished before the resize was done" }
  const { phase, message } = resizeState(pod)
  // Before the kubelet sees the change, there is only the Condition of the previous state.
  const generation = Number(record(record(pod).metadata).generation)
  const { observedGeneration } = statusOf(pod)
  // In clusters that do not return observedGeneration, the same Condition as before sending is
  // treated as not yet seen.
  const unseen =
    observedGeneration === undefined
      ? !["settled", "waiting"].includes(phase) &&
        reportedOf(pod) === reportedOf(before)
      : generation > Number(observedGeneration)
  if (unseen) return { tone: "progress", text: PHASES.waiting }
  if (phase === "settled") return { tone: "done", text: "Resized" }
  return {
    tone: phase === "infeasible" ? "failed" : "progress",
    text: PHASES[phase],
    ...(message && { detail: message }),
  }
}
