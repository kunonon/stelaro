// The investigation record. How the logs to export are chosen, and the sentences written in the
// index (contents.txt).
import { isRecord, list, record, text } from "@/domain/json"
import { logContainers, previousContainersOf } from "@/domain/overview"

export interface EvidenceLogPlan {
  pod: string
  uid: string
  namespace: string
  container: string
  previous: boolean
}

// The logs to read for one Pod, and the sentences on why others are not read. Logs known not to
// exist (the previous run of a container that has not restarted, the current run of a container
// that has not started) are not requested. Requesting them would fill the failure records
// (Operation Log) with hundreds of entries, indistinguishable from logs that could not be read.
export function evidenceLogs(pod: unknown): {
  logs: EvidenceLogPlan[]
  noCurrent: string[]
  noPrevious: string[]
} {
  const { metadata, spec, status } = record(pod)
  const { name, namespace, uid } = record(metadata)
  const base = {
    pod: text(name),
    namespace: text(namespace),
    uid: text(uid),
  }
  const statuses = new Map(
    ["containerStatuses", "initContainerStatuses", "ephemeralContainerStatuses"]
      .flatMap((field) => list(record(status)[field]))
      .filter(isRecord)
      .map((entry) => [text(entry.name), entry]),
  )
  const previous = new Set(previousContainersOf(pod))
  const scheduled = text(record(spec).nodeName) !== ""
  const logs: EvidenceLogPlan[] = []
  const noCurrent: string[] = []
  const noPrevious: string[] = []
  for (const container of logContainers({ ...record(pod), kind: "Pod" })) {
    const known = statuses.get(container)
    const label = `${base.pod} ${container}`
    // The log of a waiting container is that of the run that just ended (returned by the kubelet).
    // There is none if it has never run.
    const waiting = known !== undefined && isRecord(record(known.state).waiting)
    const never = known
      ? waiting && !previous.has(container) && !Number(known.restartCount)
      : !scheduled
    if (never) noCurrent.push(label)
    else logs.push({ ...base, container, previous: false })
    if (
      previous.has(container) ||
      Number(known?.restartCount) > 0 ||
      (!known && !never)
    )
      logs.push({ ...base, container, previous: true })
    else noPrevious.push(label)
  }
  return { logs, noCurrent, noPrevious }
}

// _ cannot be used in Pod or container names, so the file names do not collide.
export const evidenceLogFile = ({
  pod,
  container,
  previous,
}: EvidenceLogPlan): string =>
  `${pod}_${container}${previous ? "_previous" : ""}.log`

// The sentences for logs not written because they do not exist.
export function absentLogNotes(
  plans: readonly { noCurrent: string[]; noPrevious: string[] }[],
): string[] {
  const noCurrent = plans.flatMap((plan) => plan.noCurrent)
  const noPrevious = plans.flatMap((plan) => plan.noPrevious)
  return [
    ...(noCurrent.length > 0
      ? [`Not started yet, so there is no log: ${noCurrent.join(", ")}`]
      : []),
    ...(noPrevious.length > 0
      ? [
          `No previous run, so there is no previous log: ${noPrevious.join(", ")}`,
        ]
      : []),
  ]
}
