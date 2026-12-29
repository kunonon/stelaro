import { list, record, text, texts } from "@/domain/json"
import type { Listed } from "@/domain/read-note"
import type { RelatedRef } from "@/domain/resource"

// From Velero's Schedules and Backups, shows those including this namespace and the time of the
// last Completed one.
// It does not say "backed up". Whether PVC data is included, and whether it can be restored, is
// unknown.

export const VELERO_GROUP = "velero.io"

const METADATA_FIELDS = ["metadata/name", "metadata/namespace"]
// Settings that narrow by kind. The last 4 are the form that writes them per scope.
const RESOURCE_FILTERS = [
  "includedResources",
  "excludedResources",
  "includedNamespaceScopedResources",
  "excludedNamespaceScopedResources",
  "includedClusterScopedResources",
  "excludedClusterScopedResources",
]
export const SCHEDULE_FIELDS = [
  ...METADATA_FIELDS,
  "spec/paused",
  ...[
    "includedNamespaces",
    "excludedNamespaces",
    "labelSelector",
    "orLabelSelectors",
    ...RESOURCE_FILTERS,
  ].map((field) => `spec/template/${field}`),
]
export const BACKUP_FIELDS = [
  ...METADATA_FIELDS,
  "metadata/creationTimestamp",
  "metadata/labels",
  "spec/includedNamespaces",
  "spec/excludedNamespaces",
  "status/phase",
  "status/completionTimestamp",
  "status/startTimestamp",
  "status/failureReason",
  "status/validationErrors",
]

const SCHEDULE_LABEL = "velero.io/schedule-name"
const LABEL_LIMIT = 63
const FAILED = ["Failed", "PartiallyFailed", "FailedValidation"]

export type Inclusion = "yes" | "no" | "unknown"

// Velero patterns. Their meaning may differ by version, so they are not judged.
const isPattern = (name: string) => name !== "*" && /[*?[{]/.test(name)

// Whether this namespace is in the target of spec (the Backup spec and the Schedule spec.template).
export function includesNamespace(spec: unknown, namespace: string): Inclusion {
  const included = texts(record(spec).includedNamespaces)
  const excluded = texts(record(spec).excludedNamespaces)
  if (excluded.includes(namespace)) return "no"
  const listed =
    included.length === 0 ||
    included.includes("*") ||
    included.includes(namespace)
  if (!listed) return included.some(isPattern) ? "unknown" : "no"
  return excluded.some((name) => name === "*" || isPattern(name))
    ? "unknown"
    : "yes"
}

// The settings that narrow a Schedule's target.
function filtersOf(template: unknown): string[] {
  const { labelSelector, orLabelSelectors, ...rest } = record(template)
  return [
    labelSelector || list(orLabelSelectors).length > 0
      ? "Filtered by label selector"
      : "",
    RESOURCE_FILTERS.some((field) => list(rest[field]).length > 0)
      ? "Filtered by resource type"
      : "",
  ].filter(Boolean)
}

export interface BackupFailure {
  count: number
  name: string
  at: string
  reason: string
}

export interface ScheduleLine {
  key: string
  name: string
  target: RelatedRef
  paused: boolean
  included: Exclude<Inclusion, "no">
  filters: string[]
  // Among Backups that can be decided to include this namespace, the last one Completed.
  completed: { name: string; at: string } | null
  // The sentence when there is no completed. When there is one, a caveat that it may not be the
  // latest (empty if none).
  completedNote: string
  failures: BackupFailure | null
  // The number of Backups where inclusion cannot be decided.
  unknownBackups: number
}

const metadataOf = (object: unknown) => record(record(object).metadata)

const endOf = (backup: unknown) => {
  const { completionTimestamp, startTimestamp } = record(record(backup).status)
  return (
    text(completionTimestamp) ||
    text(startTimestamp) ||
    text(metadataOf(backup).creationTimestamp)
  )
}

export function scheduleLines(
  namespace: string,
  schedules: Listed,
  backups: Listed,
): ScheduleLine[] {
  return (schedules.items ?? []).flatMap((schedule): ScheduleLine[] => {
    const { spec } = record(schedule)
    const { paused, template } = record(spec)
    const included = includesNamespace(template, namespace)
    if (included === "no") return []
    const name = text(metadataOf(schedule).name)
    const home = text(metadataOf(schedule).namespace)
    const made = (backups.items ?? [])
      .filter(
        (backup) =>
          metadataOf(backup).namespace === home &&
          record(metadataOf(backup).labels)[SCHEDULE_LABEL] === name,
      )
      .map((backup) => ({
        backup,
        // A Schedule's target can be changed later, so the Backup's own target is checked too.
        includes: includesNamespace(record(backup).spec, namespace),
        phase: text(record(record(backup).status).phase),
        at: endOf(backup),
      }))
      .sort((a, b) => b.at.localeCompare(a.at))
    const own = made.filter((one) => one.includes === "yes")
    const completed = own.find((one) => one.phase === "Completed")
    const failed = own.filter(
      (one) =>
        FAILED.includes(one.phase) && (!completed || one.at > completed.at),
    )
    const latest = failed[0]
    const status = record(record(latest?.backup).status)
    const unmatched = name.length > LABEL_LIMIT
    const completedNote = unmatched
      ? "Can't tell: the Schedule name is too long to match its Backups by label"
      : backups.items === null
        ? "Can't tell: Backups were not read"
        : backups.truncated
          ? completed
            ? "Only some Backups were read, so a later one may exist"
            : "Can't tell: only some Backups were read"
          : completed
            ? ""
            : "No Completed Backup of this namespace was found"
    return [
      {
        key: `${home}/${name}`,
        name,
        target: {
          group: VELERO_GROUP,
          kind: "Schedule",
          namespace: home,
          name,
        },
        paused: paused === true,
        included,
        filters: filtersOf(template),
        completed: completed
          ? { name: text(metadataOf(completed.backup).name), at: completed.at }
          : null,
        completedNote,
        failures: latest
          ? {
              count: failed.length,
              name: text(metadataOf(latest.backup).name),
              at: latest.at,
              reason:
                text(status.failureReason) ||
                texts(status.validationErrors).join("; ") ||
                latest.phase,
            }
          : null,
        unknownBackups: made.filter((one) => one.includes === "unknown").length,
      },
    ]
  })
}
