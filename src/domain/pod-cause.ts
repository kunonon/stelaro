// Rules for grouping non-working Pods by the same cause. Reasons are chosen as in podReason
// (pod-trouble.ts); this only removes Pod names, times and Node counts so that Pods with the same
// cause get the same sentence.
import { isRecord, list, record, text } from "@/domain/json"
import { blockingContainer, podReason } from "@/domain/pod-trouble"
import type { ResourceRow } from "@/domain/resource"

export const UNREPORTED_CAUSE = "Reason not reported"

const PULL_FAILURES = [
  "ImagePullBackOff",
  "ErrImagePull",
  "RegistryUnavailable",
]

// The kind of reason an image cannot be pulled. If a sentence matches two or more, or none, no kind
// is written.
const PULL_KINDS: [string, RegExp][] = [
  [
    "authentication failed",
    /unauthorized|forbidden|authentication required|authorization failed|no basic auth credentials|pull access denied/i,
  ],
  ["not found", /not found|manifest unknown|does not exist/i],
  [
    "registry unreachable",
    /dial tcp|i\/o timeout|connection refused|no such host|network is unreachable|tls handshake|x509|deadline exceeded/i,
  ],
]

const conditionOf = (pod: unknown, type: string) =>
  record(
    list(record(record(pod).status).conditions).find(
      (condition) => record(condition).type === type,
    ),
  )

const imageOf = (pod: unknown, container: string) => {
  const spec = record(record(pod).spec)
  return text(
    record(
      [...list(spec.initContainers), ...list(spec.containers)].find(
        (entry) => record(entry).name === container,
      ),
    ).image,
  )
}

// From the scheduler's "0/5 nodes are available: 2 Insufficient memory, 3 node(s) had ….
// preemption: …", removes the Node counts and preemption sentence and turns the reasons into a
// sorted set. Not narrowed to one cause.
function schedulerReasons(message: string): string {
  const reasons = message
    .split(/\.?\s*preemption:/)[0]
    .replace(/^\d+\/\d+ nodes? (?:are|is) available:\s*/, "")
    .replace(/\.$/, "")
    .split(/,\s+(?=\d+ )/)
    .map((reason) => reason.replace(/^\d+\s+/, "").trim())
    .filter(Boolean)
  return [...new Set(reasons)].sort().join(", ")
}

// Masks name in a sentence. Parts of other names (web-config or web.example for web) are kept. Old
// WebKit lacks lookbehind, so the preceding character is captured and put back.
const mask = (message: string, name: string) =>
  name
    ? message.replace(
        new RegExp(
          `(^|[^A-Za-z0-9.-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9-]|\\.[A-Za-z0-9])`,
          "g",
        ),
        "$1…",
      )
    : message

// The cause of a not-ready Pod. Null for ready Pods, successfully finished Pods and terminating
// Pods. own is names that differ per Pod (Pod name and uid). If the sentence contains them, they
// are masked so that the same cause is not split.
export function podCause(
  pod: unknown,
  own: readonly string[] = [],
): string | null {
  const reason = podReason(pod)
  if (!reason) return null
  const written = (message: string) => own.reduce(mask, message.trim())
  const said = (head: string, message: string) =>
    message ? `${head}: ${written(message)}` : UNREPORTED_CAUSE

  if (reason.source === "container status") {
    const { blocking } = blockingContainer(pod)
    // Pods merely waiting on init containers, and containers merely running but not ready, have no
    // reason sentence.
    if (!blocking || blocking.status === "Running") return UNREPORTED_CAUSE
    if (PULL_FAILURES.includes(blocking.status)) {
      const image = imageOf(pod, blocking.name)
      const kinds = PULL_KINDS.filter(([, words]) =>
        words.test(blocking.message),
      )
      return `Cannot pull image ${image || "(unknown)"}${kinds.length === 1 ? `: ${kinds[0][0]}` : ""}`
    }
    // The sentence of a repeatedly crashing container includes the wait length and Pod name, so it
    // is grouped by how the previous run ended.
    const last =
      blocking.status === "CrashLoopBackOff" ? blocking.lastRun : null
    // For a container that stays ended, the state word (Error) is also in the how-it-ended
    // sentence, so it is not repeated.
    return (
      blocking.run?.exit ??
      said(blocking.status, last?.exit ?? blocking.message)
    )
  }

  const status = record(record(pod).status)
  if (reason.source === "Pod status") {
    // status.reason sentences (Evicted and so on) include amounts and names, so they are grouped by
    // the reason word.
    const word = text(status.reason)
    return word || written(text(status.message)) || UNREPORTED_CAUSE
  }
  const scheduled = conditionOf(pod, "PodScheduled")
  if (isRecord(scheduled) && scheduled.type && scheduled.status !== "True") {
    const why = text(scheduled.reason) || "Pending"
    const message = text(scheduled.message).trim()
    return said(
      why,
      why === "Unschedulable" ? schedulerReasons(message) : message,
    )
  }
  return written(reason.detail) || UNREPORTED_CAUSE
}

export interface PodCauseGroup {
  cause: string
  rows: ResourceRow[]
}

// Groups Pods that have not started (phase Pending) by cause, returned largest first. The rows'
// object holds the Pod fields the left list reads (row-fields.ts).
export function stuckPodGroups(rows: readonly ResourceRow[]): PodCauseGroup[] {
  const groups = new Map<string, ResourceRow[]>()
  for (const row of rows) {
    if (record(record(row.object).status).phase !== "Pending") continue
    const cause = podCause(row.object, [row.name, row.key])
    if (cause === null) continue
    groups.set(cause, [...(groups.get(cause) ?? []), row])
  }
  return [...groups]
    .map(([cause, members]) => ({ cause, rows: members }))
    .sort(
      (a, b) => b.rows.length - a.rows.length || a.cause.localeCompare(b.cause),
    )
}
