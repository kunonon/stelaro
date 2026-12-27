import { listedKind } from "@/adapter/in/hooks/listed-kind"
import {
  type ObjectReader,
  objectReader,
  readListed,
} from "@/adapter/in/hooks/object-reader"
import { offeredKinds } from "@/adapter/in/hooks/offered-kinds"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import {
  POLICY_REPORT_APIS,
  POLICY_REPORT_FIELDS,
  policyReports,
  type ReportTarget,
  VULNERABILITY_API,
  VULNERABILITY_FIELDS,
  type VulnerabilityLine,
  vulnerabilityLines,
  vulnerabilitySelector,
} from "@/domain/inspection-reports"
import { uidOf } from "@/domain/overview"
import { controllerOf } from "@/domain/owners"
import { plural } from "@/domain/plural"
import { type Listed, listedNote } from "@/domain/read-note"
import { podSpecOf } from "@/domain/references"

const WANTED = [...POLICY_REPORT_APIS, VULNERABILITY_API]

// Kinds whose managing owner also gets reports.
const OWNED_KINDS = ["Pod", "Job", "ReplicaSet"]

interface Targets {
  targets: ReportTarget[]
  // Text for targets that could not be checked.
  gaps: string[]
}

async function targetsOf(
  context: DetailContext,
  reader: ObjectReader,
  current: { name: string; uid: string } | null,
): Promise<Targets> {
  const { target, object, kinds, kindList, brief } = context
  const { kind, group } = target.kind
  const targets = [{ kind, name: target.name, uid: uidOf(object) }]
  const gaps: string[] = []
  const owner = OWNED_KINDS.includes(kind) ? controllerOf(object) : null
  if (owner) targets.push(owner)
  // The owner of a CronJob's Pod is a Job, so follows one level up to reports on the CronJob.
  if (owner?.kind === "Job" && owner.group === "batch") {
    const job = listedKind(kinds, kindList, owner)
    const check = job.kind
      ? await reader.one(
          { kind: job.kind, namespace: target.namespace, name: owner.name },
          ["metadata/uid", "metadata/ownerReferences"],
        )
      : ({ state: "unknown", reason: job.error } as const)
    if (check.state === "found" && uidOf(check.object) === owner.uid) {
      const parent = controllerOf(check.object)
      if (parent) targets.push(parent)
    } else
      gaps.push(
        `Reports about the owner of Job/${owner.name} were not checked${check.state === "unknown" ? `: ${brief(check.reason)}` : "."}`,
      )
  }
  if (group === "apps" && kind === "Deployment") {
    if (current) targets.push({ kind: "ReplicaSet", ...current })
    else
      gaps.push(
        "The current ReplicaSet could not be determined, so its reports were not checked.",
      )
  }
  return { targets, gaps }
}

async function readReports(
  context: DetailContext,
  current: { name: string; uid: string } | null,
) {
  const namespace = context.target.namespace ?? ""
  const reader = objectReader(context)
  const found = await targetsOf(context, reader, current)
  const policies = await Promise.all(
    POLICY_REPORT_APIS.map(async (api) => ({
      name: `${api.kind} resources`,
      ...(await readListed(context, reader, api, {
        namespace,
        fields: POLICY_REPORT_FIELDS,
      })),
    })),
  )
  const scan = (target: ReportTarget) =>
    readListed(context, reader, VULNERABILITY_API, {
      namespace,
      labelSelector: vulnerabilitySelector(target),
      fields: VULNERABILITY_FIELDS,
    })
  // Without permission, the first is refused and the rest are not sent thanks to the memory
  // (heldRefusals).
  const [first, ...rest] = found.targets
  const firstScan = await scan(first)
  const scans = [
    firstScan,
    // The reason for what was not sent comes with a note that it is not resent. The same reason is
    // not split into two lines.
    ...(await Promise.all(rest.map(scan))).map((one) =>
      firstScan.error && one.error.startsWith(firstScan.error)
        ? { ...one, error: firstScan.error }
        : one,
    ),
  ]
  return { ...found, policies, scans }
}

// Text when there is not a single report. If there was an unreadable list (text in notes), does not
// say there are none.
const noneFound = (
  what: string,
  notes: readonly string[],
  gaps: readonly string[],
) =>
  notes.length > 0
    ? ""
    : gaps.length > 0
      ? `No ${what} report was found for the resources that were checked.`
      : `No ${what} report about this resource was found in this namespace.`

const isClean = ({ counts, vulnerabilities }: VulnerabilityLine) =>
  vulnerabilities.length === 0 &&
  Object.values(counts).every((count) => count === 0)

// Reports section of workloads and Pods. null on clusters without the report APIs and for kinds
// without a Pod definition. Read once when the section is opened. For a Deployment, also checks
// reports on the current ReplicaSet.
export function useReports(
  context: DetailContext,
  workload: WorkloadSections | null,
) {
  const { target, object, live, reconnects, refusals, isOpen, brief } = context
  const offered = podSpecOf(object) ? offeredKinds(context, WANTED) : null
  const current = workload?.current ?? null
  // Waits while the current revision is being read. Reading before it is decided would show "none"
  // without looking at the ReplicaSet.
  const reports = useRead(
    offered && !workload?.currentPending && isOpen("reports")
      ? async () => ({
          kind: "read" as const,
          readAt: Date.now(),
          ...(await readReports(context, current)),
        })
      : null,
    {
      key: JSON.stringify([
        context.connectionId,
        target.namespace,
        uidOf(object),
        current?.uid,
      ]),
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  if (!offered) return null
  const { value } = reports
  const briefed = (what: string, listed: Listed) =>
    listedNote(what, { ...listed, error: brief(listed.error) })
  const hasPolicy = offered.kinds.slice(0, -1).some(Boolean)
  const hasScans = offered.kinds[offered.kinds.length - 1] !== null

  const policy = () => {
    if (!value || !hasPolicy) return null
    const items = value.policies.flatMap(({ items }) => items ?? [])
    const { reports, findings } = policyReports(items, value.targets)
    const notes = value.policies
      .map((listed) => briefed(listed.name, listed))
      .filter(Boolean)
    const complete = notes.length === 0 && value.gaps.length === 0
    const count = (result: "pass" | "skip") =>
      reports.reduce((sum, report) => sum + report.counts[result], 0)
    // While only partly read, says neither 0 nor none.
    const summary =
      reports.length === 0
        ? noneFound("policy", notes, value.gaps)
        : findings.length > 0 || complete
          ? `${plural(findings.length, "problem")} in ${plural(reports.length, "report")}. ${count("pass")} passed, ${count("skip")} skipped.`
          : ""
    return { reports, findings, summary, notes }
  }

  const vulnerabilities = () => {
    if (!value || !hasScans) return null
    const lines = vulnerabilityLines(
      value.scans.flatMap(({ items }) => items ?? []),
      value.targets,
    )
    const notes = [
      ...new Set(
        value.scans
          .map((listed) => briefed("VulnerabilityReports", listed))
          .filter(Boolean),
      ),
    ]
    return {
      lines,
      summary:
        lines.length === 0
          ? noneFound("vulnerability", notes, value.gaps)
          : // While only partly read, does not say 0.
            lines.every(isClean) &&
              notes.length === 0 &&
              value.gaps.length === 0
            ? `0 vulnerabilities in ${plural(lines.length, "report")}.`
            : "",
      notes,
    }
  }

  return {
    apiError: offered.error
      ? `Could not read the report APIs: ${brief(offered.error)}`
      : "",
    gaps: value?.gaps ?? [],
    policy: policy(),
    vulnerabilities: vulnerabilities(),
    loading: reports.loading || (workload?.currentPending && isOpen("reports")),
    readAt: reports.readAt,
    error: brief(reports.error),
    refresh: () => {
      refusals.clear()
      reports.refresh()
    },
  }
}

export type ReportsValue = NonNullable<ReturnType<typeof useReports>>
