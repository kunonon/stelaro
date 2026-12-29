// Why an existing workload's Pods could not start if recreated. Compares only the template with the
// names of objects in the cluster. Finding nothing does not mean it can start.
import { isRecord, record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import { enforcedLevel, podViolations } from "@/domain/pod-security-level"
import {
  accountPulls,
  type Check,
  isFinished,
  isGeneratedClaim,
  lackingKeys,
  podSpecOf,
  type ReferenceRow,
  type ReferenceUse,
  referenceKey,
  referenceRows,
  referencesOf,
  TEMPLATE_REFERENCE_FIELDS,
  whereText,
} from "@/domain/references"
import { apiGroupOf } from "@/domain/resource"

// Environment variable values are not read. volumes are read whole to identify disallowed types
// (Pod Security).
export const RESTART_FIELDS: readonly string[] = [
  ...TEMPLATE_REFERENCE_FIELDS,
  "metadata/namespace",
  "metadata/deletionTimestamp",
  "spec/suspend",
  ...["spec/template/spec", "spec/jobTemplate/spec/template/spec"].flatMap(
    (prefix) =>
      [
        "nodeSelector",
        "hostNetwork",
        "hostPID",
        "hostIPC",
        "os",
        "securityContext",
        "volumes",
        "containers/ports",
        "containers/securityContext",
        "initContainers/ports",
        "initContainers/securityContext",
      ].map((field) => `${prefix}/${field}`),
  ),
]

export interface RestartTarget {
  group: string
  kind: string
  namespace: string
  name: string
  object: unknown
  // Required targets. Pull settings copied from the ServiceAccount are not included yet.
  uses: ReferenceUse[]
  nodeSelector: Record<string, string>
}

// What is checked. Excludes finished Jobs, terminating objects, and ReplicaSets whose owner has a
// template.
export function restartTargets(objects: readonly unknown[]): RestartTarget[] {
  return objects.flatMap((object) => {
    const { apiVersion, kind, metadata } = record(object)
    const { name, namespace, deletionTimestamp } = record(metadata)
    const spec = podSpecOf(object)
    if (
      !spec ||
      deletionTimestamp ||
      isFinished(object) ||
      (kind === "ReplicaSet" && controllerOf(object))
    )
      return []
    return {
      group: apiGroupOf(text(apiVersion)),
      kind: text(kind),
      namespace: text(namespace),
      name: text(name),
      object,
      uses: referencesOf(object).filter(
        (use) => !use.optional && !isGeneratedClaim(object, use),
      ),
      nodeSelector: Object.fromEntries(
        Object.entries(record(spec.nodeSelector)).map(([key, value]) => [
          key,
          text(value),
        ]),
      ),
    }
  })
}

// The rows of required targets for one workload. account is the ServiceAccount object itself (null
// if not read).
export const requiredRows = (
  { uses }: RestartTarget,
  account: unknown,
): ReferenceRow[] =>
  referenceRows([...uses, ...(account ? accountPulls(uses, account) : [])])

// What exists in the cluster. If unreadable, the reason text.
export interface RestartFacts {
  // For kinds without a namespace, namespace is ignored.
  check: (namespace: string, reference: string) => Check | undefined
  nodes: readonly { labels: unknown }[] | { unread: string }
  // Namespace labels. null if none can be read (every row would give the same reason, so the caller
  // reports it once).
  labels:
    | ((namespace: string) => { labels: unknown } | { unread: string })
    | null
}

export interface RestartRow
  extends Pick<RestartTarget, "group" | "kind" | "namespace" | "name"> {
  lines: string[]
}

export interface RestartFindings {
  failing: RestartRow[]
  // Things not creating Pods now. They cannot start when scaled up or resumed.
  idle: RestartRow[]
  unknown: RestartRow[]
  // Not failures, but Pods are not created.
  notes: RestartRow[]
}

// Why no Pods are created now. null if they are.
function idleReason({ kind, object }: RestartTarget): string | null {
  const { replicas, suspend } = record(record(object).spec)
  if (replicas === 0) return "Scaled to 0 replicas"
  return (kind === "CronJob" || kind === "Job") && suspend === true
    ? "Suspended"
    : null
}

// Each reference row includes the target's name and the field where it is written.
function referenceLines(
  rows: readonly ReferenceRow[],
  checkOf: (row: ReferenceRow) => Check | undefined,
) {
  const problems: string[] = []
  const unknowns: string[] = []
  for (const row of rows) {
    const named = `${row.kind} ${row.name}`
    const where = (uses: readonly ReferenceUse[]) => ` (${whereText(uses)})`
    const check = checkOf(row)
    if (check?.state === "missing") {
      const line = `${named} was not found${where(row.uses)}`
      if (row.uses.every(({ delivery }) => delivery === "pull"))
        unknowns.push(`${line}. The image may still be available without it.`)
      else if (row.kind === "StorageClass")
        unknowns.push(`${line}. It matters only for new volume claims.`)
      else problems.push(line)
    } else if (check?.state === "found") {
      const lacking = lackingKeys(row, check.object)
      for (const key of new Set(lacking.map(({ key }) => key)))
        problems.push(
          `Key ${key} was not found in ${named}${where(lacking.filter((use) => use.key === key))}`,
        )
    } else {
      unknowns.push(
        `${named} was not checked${where(row.uses)}${check?.state === "unknown" ? `: ${check.reason}` : ""}`,
      )
    }
  }
  return { problems, unknowns }
}

export function restartFindings(
  targets: readonly RestartTarget[],
  facts: RestartFacts,
): RestartFindings {
  const found: RestartFindings = {
    failing: [],
    idle: [],
    unknown: [],
    notes: [],
  }
  for (const target of targets) {
    const { group, kind, namespace, name, object, uses, nodeSelector } = target
    const checkOf = (row: Pick<ReferenceRow, "kind" | "name">) =>
      facts.check(namespace, referenceKey(row))
    const accountUse = uses.find(({ kind }) => kind === "ServiceAccount")
    const account = accountUse && checkOf(accountUse)
    const { problems, unknowns } = referenceLines(
      requiredRows(target, account?.state === "found" ? account.object : null),
      checkOf,
    )
    const notes: string[] = []

    const labels = Object.entries(nodeSelector)
    if (labels.length > 0) {
      const selector = labels
        .map(([key, value]) => `${key}=${value}`)
        .join(", ")
      if ("unread" in facts.nodes)
        unknowns.push(
          `nodeSelector ${selector} was not checked: ${facts.nodes.unread}`,
        )
      else if (
        !facts.nodes.some((node) =>
          labels.every(([key, value]) => record(node.labels)[key] === value),
        )
      ) {
        const line = `No current Node matches nodeSelector ${selector}`
        // It is normal for a DaemonSet with no matching Node to create no Pods.
        if (kind === "DaemonSet") notes.push(`${line}, so no Pods are created`)
        else problems.push(line)
      }
    }

    const spec = podSpecOf(object)
    const namespaceFacts = facts.labels?.(namespace)
    if (namespaceFacts && "unread" in namespaceFacts)
      unknowns.push(
        `Pod Security of namespace ${namespace} was not checked: ${namespaceFacts.unread}`,
      )
    else if (namespaceFacts) {
      const enforced = enforcedLevel(namespaceFacts.labels)
      // Windows Pods are exempt from some restricted checks. Written values alone cannot prove
      // noncompliance.
      const windows = isRecord(spec?.os) && spec.os.name === "windows"
      const level = enforced === "restricted" && windows ? "baseline" : enforced
      if (level !== null) {
        const written = podViolations(level, spec, true)
        const rest = podViolations(level, spec).filter(
          (line) => !written.includes(line),
        )
        const enforces = `Namespace ${namespace} enforces the ${enforced} Pod Security level`
        if (written.length > 0)
          problems.push(`${enforces}: ${written.join("; ")}`)
        if (rest.length > 0)
          unknowns.push(
            `${enforces}, and the template does not set what the level requires: ${rest.join("; ")}`,
          )
      }
    }

    const row = (lines: string[]) => ({ group, kind, namespace, name, lines })
    const idle = idleReason(target)
    if (problems.length > 0) {
      if (idle) found.idle.push(row([idle, ...problems]))
      else found.failing.push(row(problems))
    }
    if (unknowns.length > 0)
      found.unknown.push(row([...(idle ? [idle] : []), ...unknowns]))
    if (notes.length > 0) found.notes.push(row(notes))
  }
  return found
}

// What is never checked.
export const RESTART_UNCHECKED: readonly string[] = [
  "whether images can be pulled",
  "free capacity on Nodes, taints, and affinity",
  "changes and refusals by admission webhooks",
  "Pod Security defaults set for the whole cluster",
  "Nodes that an autoscaler could add",
  "values inside ConfigMaps and Secrets",
  "workloads of custom resources",
]
