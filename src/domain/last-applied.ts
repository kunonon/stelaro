// The difference between the last applied version (the body client-side apply leaves in an
// annotation) and the current values.
import {
  type FieldChange,
  type FieldPath,
  fieldChanges,
} from "@/domain/field-changes"
import { isServerField } from "@/domain/forecast"
import { isRecord, record, text } from "@/domain/json"
import { managersOf } from "@/domain/managed-fields"
import { LAST_APPLIED } from "@/domain/manifest"
import { valuePair, withoutStringData } from "@/domain/manifest-review"
import { isSameQuantity } from "@/domain/quantity"

export interface AppliedChange {
  // Written the same way as Kubernetes field.Path.
  field: string
  applied: string
  live: string
  // Names of the writers that currently own the field. Empty if not recorded.
  managers: string[]
}

export type AppliedChanges =
  | { state: "compared"; changes: AppliedChange[] }
  // Cannot compare: no annotation, the body cannot be read, or the applied API version differs.
  | { state: "missing" | "unreadable" }
  | { state: "version"; applied: string; live: string }

const appliedText = (object: unknown) =>
  text(record(record(record(object).metadata).annotations)[LAST_APPLIED])

export const hasLastApplied = (object: unknown) => appliedText(object) !== ""

// Blocks that list only keys and values chosen by the user. The way values are written is
// meaningful, and empty text remains.
const isFreeText = (path: FieldPath) =>
  ["data", "stringData", "binaryData"].includes(String(path[0])) ||
  path.includes("labels") ||
  path.includes("annotations") ||
  path.includes("selector") ||
  path.includes("matchLabels") ||
  path.includes("nodeSelector")

// Fields of built-in kinds where empty text or 0 means "unspecified", and the defaults the API
// server fills in instead. null is a field whose value is not decided by assignment or the like. A
// value different from the default is shown as a change after apply.
// ponytail: decided by field name alone, without looking at the kind. If CRDs with fields of the
// same names cause trouble, split by kind.
const FILLED = new Map<unknown, readonly unknown[] | null>([
  ["clusterIP", null],
  ["volumeName", null],
  ["nodeName", null],
  ["nodePort", null],
  ["healthCheckNodePort", null],
  ["hostPort", null],
  ["targetPort", null],
  ["sessionAffinity", ["None"]],
  ["externalTrafficPolicy", ["Cluster"]],
  ["internalTrafficPolicy", ["Cluster"]],
  ["protocol", ["TCP"]],
  ["type", ["ClusterIP", "Opaque", "RollingUpdate"]],
  ["podManagementPolicy", ["OrderedReady"]],
  ["concurrencyPolicy", ["Allow"]],
  ["restartPolicy", ["Always"]],
  ["dnsPolicy", ["ClusterFirst"]],
  ["schedulerName", ["default-scheduler"]],
  ["serviceAccountName", ["default"]],
  ["serviceAccount", ["default"]],
  ["imagePullPolicy", ["Always", "IfNotPresent"]],
  ["terminationMessagePath", ["/dev/termination-log"]],
  ["terminationMessagePolicy", ["File"]],
  ["scheme", ["HTTP"]],
  ["timeoutSeconds", [1]],
  ["periodSeconds", [10]],
  ["successThreshold", [1]],
  ["failureThreshold", [3]],
  ["persistentVolumeReclaimPolicy", ["Retain"]],
  ["apiGroup", ["rbac.authorization.k8s.io"]],
])

const isFilled = (path: FieldPath, before: unknown, after: unknown) => {
  if (before !== "" && before !== 0) return false
  const defaults = FILLED.get(path[path.length - 1])
  return defaults === null || (defaults?.includes(after) ?? false)
}

// Blocks of fields that hold quantities. Only here are values compared as quantities, so that
// differences in non-quantity values, such as "1" and "1.0" in environment variables, are not
// hidden.
const QUANTITIES = [
  "limits",
  "requests",
  "capacity",
  "overhead",
  "hard",
  "min",
  "max",
  "default",
  "defaultRequest",
  "sizeLimit",
  "divisor",
  "averageValue",
]

// A value with no content. The API server may not store empty values and the defaults false and 0
// for built-in kinds.
// ponytail: for CRDs, a false or 0 that was really removed is not counted either. If needed,
// compare with the schema defaults.
const isEmpty = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  value === "" ||
  value === false ||
  value === 0 ||
  (Array.isArray(value)
    ? value.every(isEmpty)
    : isRecord(value) && Object.values(value).every(isEmpty))

// Of the written fields (written), those whose current value differs. Quantity notation, empty
// values the API server does not store and defaults filled in instead are not counted as
// differences. Fields only in the current version are not returned.
export const writtenChanges = (
  written: unknown,
  object: unknown,
): FieldChange[] =>
  fieldChanges(written, object).filter(({ path, before, after }) => {
    if (before === undefined || isServerField(path)) return false
    const free = isFreeText(path)
    if (after === undefined && isEmpty(before))
      return free && !isRecord(before) && !Array.isArray(before)
    if (!free && isFilled(path, before, after)) return false
    return !(
      !free &&
      path.some((key) => QUANTITIES.includes(String(key))) &&
      isSameQuantity(before, after)
    )
  })

// Of the fields in the annotation, those whose current value differs. Fields only in the current
// version (defaults, things others added) are not shown, since they cannot be determined to have
// changed after apply. Values are masked if secret.
export function changedSinceApply(
  object: unknown,
  secret: boolean,
): AppliedChanges {
  const annotation = appliedText(object)
  if (annotation === "") return { state: "missing" }
  let applied: unknown
  try {
    applied = JSON.parse(annotation)
  } catch {
    return { state: "unreadable" }
  }
  if (!isRecord(applied)) return { state: "unreadable" }
  const from = text(applied.apiVersion)
  const to = text(record(object).apiVersion)
  if (from !== to) return { state: "version", applied: from, live: to }
  const changes = writtenChanges(
    secret ? withoutStringData(applied) : applied,
    object,
  )
  return {
    state: "compared",
    changes: changes.map(({ label, path, before, after }) => {
      const [was, is] =
        secret && path[0] === "data"
          ? ["Hidden", "Hidden"]
          : valuePair(before, after)
      return {
        field: label,
        applied: was,
        live: after === undefined ? "Not set" : is,
        managers:
          after === undefined
            ? []
            : [
                ...new Set(
                  managersOf(object, path).map(({ manager }) => manager),
                ),
              ],
      }
    }),
  }
}
