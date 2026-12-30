import { list, record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"

// Ties PolicyReports from Kyverno and others, and VulnerabilityReports from Trivy Operator, to
// their targets. Targets are decided by uid (reports of an object recreated with the same name are
// not mixed in).

export const POLICY_REPORT_APIS = [
  { group: "wgpolicyk8s.io", kind: "PolicyReport" },
  { group: "openreports.io", kind: "Report" },
] as const
export const VULNERABILITY_API = {
  group: "aquasecurity.github.io",
  kind: "VulnerabilityReport",
}

const METADATA_FIELDS = [
  "metadata/name",
  "metadata/uid",
  "metadata/creationTimestamp",
  "metadata/ownerReferences",
]
export const POLICY_REPORT_FIELDS = [
  ...METADATA_FIELDS,
  "scope",
  ...[
    "policy",
    "rule",
    "result",
    "severity",
    "message",
    "resources",
    "timestamp",
  ].map((field) => `results/${field}`),
]
export const VULNERABILITY_FIELDS = [
  ...METADATA_FIELDS,
  "metadata/labels",
  "report/updateTimestamp",
  "report/summary",
  ...[
    "vulnerabilityID",
    "severity",
    "resource",
    "installedVersion",
    "fixedVersion",
  ].map((field) => `report/vulnerabilities/${field}`),
]

export interface ReportTarget {
  kind: string
  name: string
  uid: string
}

const labelOfTarget = ({ kind, name }: ReportTarget) => `${kind}/${name}`
const metadataOf = (object: unknown) => record(record(object).metadata)

export type PolicyResult = "fail" | "error" | "warn" | "pass" | "skip"

export interface PolicyReportLine {
  key: string
  name: string
  // Of the targets in this section, those the reports point to.
  targets: string[]
  created: string
  // The newest of the result times. Empty if none.
  updated: string
  counts: Record<PolicyResult, number>
}

export interface PolicyFinding {
  key: string
  target: string
  policy: string
  rule: string
  result: Exclude<PolicyResult, "pass" | "skip">
  severity: string
  message: string
  created: string
  updated: string
}

const RESULTS: readonly PolicyResult[] = [
  "fail",
  "error",
  "warn",
  "pass",
  "skip",
]
const SEVERITIES = ["critical", "high", "medium", "low", "info", "unknown"]
const severityRank = (severity: string) => {
  const rank = SEVERITIES.indexOf(severity.toLowerCase())
  return rank < 0 ? SEVERITIES.length : rank
}

// If there is a uid, decides by uid alone. References without one are decided by kind and name.
const targetOf = (
  reference: unknown,
  targets: readonly ReportTarget[],
): ReportTarget | undefined => {
  const { uid, kind, name } = record(reference)
  return targets.find((target) =>
    text(uid)
      ? text(uid) === target.uid
      : text(kind) === target.kind && text(name) === target.name,
  )
}

const timeOf = (timestamp: unknown) => {
  const { seconds } = record(timestamp)
  return typeof seconds === "number" && seconds > 0
    ? new Date(seconds * 1000).toISOString()
    : ""
}

export function policyReports(
  items: readonly unknown[],
  targets: readonly ReportTarget[],
): { reports: PolicyReportLine[]; findings: PolicyFinding[] } {
  const reports: PolicyReportLine[] = []
  const findings: PolicyFinding[] = []
  for (const object of items) {
    const { scope, results } = record(object)
    // With a scope, every result belongs to the scope object. Without one, selection is by each
    // result's resources.
    const scoped = scope === undefined ? null : targetOf(scope, targets)
    if (scope !== undefined && !scoped) continue
    const matched = list(results).flatMap((result) => {
      const target =
        scoped ??
        list(record(result).resources)
          .map((one) => targetOf(one, targets))
          .find(Boolean)
      return target ? [{ result: record(result), target }] : []
    })
    if (!scoped && matched.length === 0) continue
    const name = text(metadataOf(object).name)
    const key = text(metadataOf(object).uid) || name
    const created = text(metadataOf(object).creationTimestamp)
    const times = matched.map(({ result }) => timeOf(result.timestamp)).sort()
    const updated = times[times.length - 1] ?? ""
    const counts = { fail: 0, error: 0, warn: 0, pass: 0, skip: 0 }
    matched.forEach(({ result, target }, index) => {
      const value = RESULTS.find((one) => one === result.result)
      if (!value) return
      counts[value] += 1
      if (value === "pass" || value === "skip") return
      findings.push({
        key: `${key}/${index}`,
        target: labelOfTarget(target),
        policy: text(result.policy),
        rule: text(result.rule),
        result: value,
        severity: text(result.severity),
        message: text(result.message),
        created,
        updated,
      })
    })
    reports.push({
      key,
      name,
      targets: [
        ...new Set(
          (scoped ? [scoped] : matched.map(({ target }) => target)).map(
            labelOfTarget,
          ),
        ),
      ],
      created,
      updated,
      counts,
    })
  }
  findings.sort(
    (a, b) =>
      RESULTS.indexOf(a.result) - RESULTS.indexOf(b.result) ||
      severityRank(a.severity) - severityRank(b.severity),
  )
  return { reports, findings }
}

const LABEL_LIMIT = 63
const RESOURCE_KIND_LABEL = "trivy-operator.resource.kind"
const RESOURCE_NAME_LABEL = "trivy-operator.resource.name"

// A name too long to be a label value is looked up by kind only and selected by owner uid (Trivy
// Operator makes the examined object the owner of the report).
export const vulnerabilitySelector = ({ kind, name }: ReportTarget) =>
  [
    `${RESOURCE_KIND_LABEL}=${kind}`,
    ...(name.length <= LABEL_LIMIT ? [`${RESOURCE_NAME_LABEL}=${name}`] : []),
  ].join(",")

export interface Vulnerability {
  key: string
  id: string
  severity: string
  package: string
  installed: string
  fixed: string
}

export interface VulnerabilityLine {
  key: string
  target: string
  container: string
  counts: {
    critical: number
    high: number
    medium: number
    low: number
    unknown: number
  }
  // Number that have a fixed version.
  fixable: number
  created: string
  updated: string
  // Those with a fixed version first, each group in order of severity.
  vulnerabilities: Vulnerability[]
}

export function vulnerabilityLines(
  items: readonly unknown[],
  targets: readonly ReportTarget[],
): VulnerabilityLine[] {
  const lines = new Map<string, VulnerabilityLine>()
  for (const object of items) {
    const labels = record(metadataOf(object).labels)
    const owner = controllerOf(object)
    const target = owner
      ? targets.find(({ uid }) => uid === owner.uid)
      : targetOf(
          {
            kind: labels[RESOURCE_KIND_LABEL],
            name: labels[RESOURCE_NAME_LABEL],
          },
          targets,
        )
    if (!target) continue
    const { uid, name } = metadataOf(object)
    const key = text(uid) || text(name)
    const { summary, updateTimestamp, vulnerabilities } = record(
      record(object).report,
    )
    const count = (field: string) => {
      const value = record(summary)[field]
      return typeof value === "number" ? value : 0
    }
    const found = list(vulnerabilities)
      .map((entry, index): Vulnerability => {
        const one = record(entry)
        return {
          key: String(index),
          id: text(one.vulnerabilityID),
          severity: text(one.severity),
          package: text(one.resource),
          installed: text(one.installedVersion),
          fixed: text(one.fixedVersion),
        }
      })
      .sort(
        (a, b) =>
          Number(!a.fixed) - Number(!b.fixed) ||
          severityRank(a.severity) - severityRank(b.severity),
      )
    lines.set(key, {
      key,
      target: labelOfTarget(target),
      container: text(labels["trivy-operator.container.name"]),
      counts: {
        critical: count("criticalCount"),
        high: count("highCount"),
        medium: count("mediumCount"),
        low: count("lowCount"),
        unknown: count("unknownCount"),
      },
      fixable: found.filter(({ fixed }) => fixed).length,
      created: text(metadataOf(object).creationTimestamp),
      updated: text(updateTimestamp),
      vulnerabilities: found,
    })
  }
  return [...lines.values()]
}
