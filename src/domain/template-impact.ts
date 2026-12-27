import { type FieldChange, fieldChanges } from "@/domain/field-changes"
import {
  type Forecast,
  isServerField,
  type ManifestChange,
} from "@/domain/forecast"
import { record } from "@/domain/json"
import {
  fieldList,
  replicaCount,
  scaleForecast,
  templateChanges,
} from "@/domain/pod-impact"

// Warnings for kinds where the controller does not replace existing Pods even if the template
// changes. The changed template is used from the next Job for CronJob, and from the next created
// Pod for ReplicaSet and ReplicationController. A Job's template cannot change after creation.

// The spec field holding the template.
const TEMPLATES = new Map([
  ["batch/v1 CronJob", "jobTemplate"],
  ["batch/v1 Job", "template"],
  ["apps/v1 ReplicaSet", "template"],
  ["v1 ReplicationController", "template"],
])

const templateOf = (object: unknown) => {
  const { apiVersion, kind } = record(object)
  return TEMPLATES.get(`${apiVersion} ${kind}`)
}

export const hasTemplateImpact = (object: unknown) =>
  templateOf(object) !== undefined

export function templateImpact(change: ManifestChange): Forecast[] {
  const field = templateOf(change.before)
  if (field === undefined) return []
  const isJob = record(change.before).kind === "Job"
  const before = record(record(change.before).spec)
  const after = record(record(change.after).spec)
  const changes = fieldChanges(change.before, change.after).filter(
    ({ path }) => !isServerField(path),
  )
  const isTemplate = ({ path }: FieldChange) =>
    path[0] === "spec" && path[1] === field
  const template = templateChanges(changes.filter(isTemplate), change.checked)
  const basis = (...reasons: string[]) => [
    ...fieldList(changes),
    ...reasons,
    ...(change.checked
      ? []
      : [
          "Based on your edits. Admission webhooks and controllers can change the result.",
        ]),
  ]
  const line = (
    tone: Forecast["tone"],
    text: string,
    ...reasons: string[]
  ): Forecast => ({
    id: "pods",
    group: "recreates",
    tone,
    text,
    details: basis(...reasons),
  })
  const unclear = () =>
    line(
      "note",
      "Can't tell if this changes the pod template",
      ...template.unclear.map(
        ({ label }) =>
          `${label}: the API server may fill in the value that was there before.`,
      ),
    )

  if (field === "jobTemplate") {
    if (template.changed)
      return [
        line(
          "effect",
          "Takes effect from the next Job. Running Jobs keep the old version",
          ...(after.suspend === true
            ? [
                "The CronJob is suspended. No Job starts until you resume it or run it by hand.",
              ]
            : []),
        ),
      ]
    // The impact of schedule changes comes from the time warning.
    return template.unclear.length > 0 ? [unclear()] : []
  }

  if (isJob && template.changed) {
    // Changes only to changeable fields of a suspended Job, once the API server accepts them.
    if (change.checked)
      return [
        line(
          "effect",
          "Only pods the Job creates from now on use the template",
        ),
      ]
    return before.suspend === true
      ? [
          line(
            "note",
            "Can't tell if the API server accepts this change",
            "Only some fields of a Job's pod template can be changed, and only while the Job is suspended.",
          ),
        ]
      : [
          line(
            "warning",
            "The API server rejects this change. The pod template of a Job can't be changed. Create a new Job instead",
          ),
        ]
  }

  const from = isJob ? 0 : replicaCount(before)
  const to = isJob ? 0 : replicaCount(after)
  const scaled =
    from === null || to === null || from === to
      ? []
      : [
          scaleForecast(
            {
              from,
              to,
              removed:
                before.replicas != null &&
                record(record(change.edited).spec).replicas == null,
            },
            basis,
          ),
        ]
  if (template.changed)
    return [
      line(
        "effect",
        "Existing pods keep the old version. Only pods created from now on use the new template",
      ),
      ...scaled,
    ]
  if (template.unclear.length > 0) return [unclear(), ...scaled]
  // Some fields, such as a Job's parallelism and suspend, stop Pods, so decide only those known not
  // to affect them.
  const unknown = changes.filter(
    (item) =>
      !isTemplate(item) &&
      !(
        item.path[0] === "metadata" &&
        ["labels", "annotations"].includes(String(item.path[1]))
      ) &&
      !(
        !isJob &&
        item.path[0] === "spec" &&
        ["replicas", "minReadySeconds"].includes(String(item.path[1]))
      ),
  )
  if (unknown.length > 0 || from === null || to === null)
    return [
      line(
        "note",
        "Can't tell if this restarts pods",
        ...unknown.map(
          ({ label }) => `${label}: the effect on pods is not known.`,
        ),
      ),
      ...scaled,
    ]
  return scaled.length > 0 ? scaled : [line("note", "Does not restart pods")]
}
