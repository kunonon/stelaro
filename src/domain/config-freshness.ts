// Compares the last write to a ConfigMap or Secret with the time the container started.
// The times only tell that the value may be old. Whether a key in use changed cannot be known.
import { isRecord, list, record, text } from "@/domain/json"
import { type LastWrite, lastWriteOf } from "@/domain/managed-fields"
import { runTimesOf } from "@/domain/overview"
import { plural } from "@/domain/plural"
import {
  type ReferenceUse,
  referenceKey,
  referencesOf,
} from "@/domain/references"

// The margin for clock skew between the API server and Node and for rounding to seconds. Within
// this difference, which came first is not decided.
export const CLOCK_SLACK_MS = 5000

// Whether it started before the last write. reason is why it cannot be decided.
type Verdict = { before: boolean } | { reason: string }

function compare(startedAt: string, write: LastWrite | null): Verdict {
  const gap = write
    ? Date.parse(startedAt) - Date.parse(write.time)
    : Number.NaN
  if (!write || Number.isNaN(gap)) return { reason: "no write time recorded" }
  if (Math.abs(gap) <= CLOCK_SLACK_MS)
    return { reason: "written within seconds of the container start" }
  if (gap < 0) return { before: true }
  return write.recorded
    ? { before: false }
    : { reason: "no write time recorded" }
}

// Whether the usage reads the value only when the container starts. An init container runs only
// once, so it does not re-read volumes either.
export const readsAtStart = ({ delivery, container }: ReferenceUse) =>
  delivery === "env" ||
  delivery === "subPath" ||
  (delivery === "volume" && container?.role === "init")

// The start time of running containers.
function startsOf(pod: unknown): Map<string, string> {
  const status = record(record(pod).status)
  return new Map(
    [
      ...list(status.initContainerStatuses),
      ...list(status.containerStatuses),
      ...list(status.ephemeralContainerStatuses),
    ]
      .filter(isRecord)
      .map((entry): [string, string] => [
        text(entry.name),
        runTimesOf(record(entry.state).running).startedAt,
      ])
      .filter(([, startedAt]) => startedAt !== ""),
  )
}

export interface FreshnessLine {
  text: string
  // Whether the line warns that the value may be old.
  stale: boolean
  // Whether the line tried to compare and could not decide.
  unsure?: true
}

const NOT_COMPARED: FreshnessLine = {
  text: "Not compared (volume)",
  stale: false,
}

// Whether a volume that is not compared is used. One no container mounts has nothing to compare.
const volumeLines = (uses: readonly ReferenceUse[]): FreshnessLine[] =>
  uses.some(
    (use) =>
      use.delivery === "volume" && use.container !== null && !readsAtStart(use),
  )
    ? [NOT_COMPARED]
    : []

// The lines for one reference of one Pod. uses must hold only the places that use that reference.
// Containers with the same result are merged.
export function podFreshness(
  uses: readonly ReferenceUse[],
  pod: unknown,
  source: unknown,
): FreshnessLine[] {
  const starts = startsOf(pod)
  const write = lastWriteOf(source)
  const names = [
    ...new Set(
      uses.filter(readsAtStart).map(({ container }) => container?.name),
    ),
  ].filter((name) => name !== undefined)
  const results = new Map<string, { stale: boolean; names: string[] }>()
  for (const name of names) {
    const startedAt = starts.get(name)
    const verdict: Verdict = startedAt
      ? compare(startedAt, write)
      : { reason: "the container is not running" }
    const line =
      "reason" in verdict
        ? `Can't tell: ${verdict.reason}`
        : `Started ${verdict.before ? "before" : "after"} the last write`
    const stale = "before" in verdict && verdict.before
    const result = results.get(line) ?? { stale, names: [] }
    results.set(line, { stale, names: [...result.names, name] })
  }
  return [
    ...[...results]
      .map(
        ([line, { stale, names: containers }]): FreshnessLine => ({
          text: names.length > 1 ? `${line} (${containers.join(", ")})` : line,
          stale,
          ...(line.startsWith("Can't tell") && { unsure: true }),
        }),
      )
      .sort((a, b) => Number(b.stale) - Number(a.stale)),
    ...volumeLines(uses),
  ]
}

const wayOf = ({ container, delivery }: ReferenceUse) =>
  `${delivery} ${container?.name}`

// Lines that summarize the Pods underneath as counts. unowned are those that cannot be confirmed to
// be Pods of this workload, counted separately rather than silently dropped.
// usesOf is a function that looks up from a Pod the places using this reference. When comparing the
// same Pod repeatedly, pass one that returns already extracted values.
export function podsFreshness(
  target: Pick<ReferenceUse, "kind" | "name">,
  uses: readonly ReferenceUse[],
  { owned, unowned = [] }: { owned: unknown[]; unowned?: unknown[] },
  source: unknown,
  usesOf: (pod: unknown) => readonly ReferenceUse[] = referencesOf,
): FreshnessLine[] {
  if (!uses.some(readsAtStart)) return volumeLines(uses)
  const write = lastWriteOf(source)
  const key = referenceKey(target)
  // Compares only the usages shown in this line. Results of containers in other lines are not mixed
  // in.
  const compared = new Set(uses.map(wayOf))
  // The result per Pod. null for Pods not using it and Pods with no running container.
  const verdictOf = (pod: unknown): Verdict | null => {
    const starts = startsOf(pod)
    const verdicts = usesOf(pod)
      .filter(
        (use) =>
          referenceKey(use) === key &&
          readsAtStart(use) &&
          compared.has(wayOf(use)),
      )
      .flatMap(({ container }) => {
        const startedAt = starts.get(container?.name ?? "")
        return startedAt ? [compare(startedAt, write)] : []
      })
    return (
      verdicts.find((verdict) => "before" in verdict && verdict.before) ??
      verdicts.find((verdict) => "reason" in verdict) ??
      verdicts[0] ??
      null
    )
  }
  const results = owned.map(verdictOf).filter((verdict) => verdict !== null)
  const before = results.filter(
    (verdict) => "before" in verdict && verdict.before,
  ).length
  const unknown = results.flatMap((verdict) =>
    "reason" in verdict ? [verdict.reason] : [],
  )
  const strangers = unowned.map(verdictOf).filter(Boolean).length
  const lines: FreshnessLine[] = []
  if (results.length > unknown.length)
    lines.push({
      text: `${before} of ${plural(results.length, "pod")} started before the last write`,
      stale: before > 0,
    })
  if (unknown.length > 0)
    lines.push({
      text: `Can't tell for ${plural(unknown.length, "pod")}: ${unknown[0]}`,
      stale: false,
      unsure: true,
    })
  if (strangers > 0)
    lines.push({
      text: `Can't tell for ${plural(strangers, "pod")}: could not check whether this workload owns ${strangers === 1 ? "it" : "them"}`,
      stale: false,
      unsure: true,
    })
  if (lines.length === 0)
    lines.push({ text: "No running pods to compare", stale: false })
  return [...lines, ...volumeLines(uses)]
}

export const STALE_NOTE =
  "These containers may still use old values. The last write may have changed only another key or a label."
export const VOLUME_NOTE =
  "Volumes are not compared. The kubelet usually updates their files, but the app may need to read them again."
