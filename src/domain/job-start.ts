// Builds the body of a Job to run now from a CronJob or a finished Job.
import {
  type CreateStart,
  managedCopyNotes,
  UNSAVED,
} from "@/domain/create-start"
import { activeJobs } from "@/domain/cron-schedule"
import { jobEnd, ownedRuns } from "@/domain/cronjob-runs"
import { isRecord, record, text } from "@/domain/json"
import { uidOf } from "@/domain/overview"
import type { ResourceTable } from "@/domain/resource"
import { forCreate } from "@/domain/server-fields"

// The same annotation kubectl create job --from=cronjob adds.
const MANUAL = { "cronjob.kubernetes.io/instantiate": "manual" }
// The annotation in which the controller writes which schedule it created it for.
const SCHEDULED_AT = "batch.kubernetes.io/cronjob-scheduled-timestamp"
const NAME_LIMIT = 63
// Does not keep lengthening the name when running again from a manually run Job.
const MANUAL_NAME = /-manual-[a-z0-9]{5}$/

// Fits into 63 characters so it can be used as a Pod name and Job label.
export function manualJobName(source: string, suffix: string): string {
  const tail = `-manual-${suffix}`
  const base = source
    .replace(MANUAL_NAME, "")
    .slice(0, NAME_LIMIT - tail.length)
    .replace(/[-.]+$/, "")
  return `${base}${tail}`
}

// Unfinished Jobs of the same CronJob. jobs is the list of Jobs in the same namespace, or why it
// could not be read.
export type RunningJobs =
  | { table: ResourceTable; error?: undefined }
  | { error: string }

export function runningNotes(cronJob: unknown, jobs: RunningJobs): string[] {
  const others =
    jobs.error === undefined
      ? ownedRuns(jobs.table, uidOf(cronJob))
          .filter(({ object }) => jobEnd(object) === null)
          .map(({ name }) => name)
      : []
  // Suspended Jobs and Jobs not yet started are included too.
  const unfinished = [...new Set([...activeJobs(cronJob), ...others])]
  const gap =
    jobs.error !== undefined
      ? `Other unfinished jobs could not be checked: ${jobs.error}`
      : jobs.table.truncated
        ? "Not all jobs in this namespace were read, so there may be other unfinished jobs."
        : null
  return [
    ...(unfinished.length > 0
      ? [
          `Not finished yet: ${unfinished.join(", ")}. A manual run is not limited by concurrencyPolicy, so the new job can run alongside.`,
        ]
      : []),
    ...(gap === null ? [] : [gap]),
  ]
}

// The CronJob to make the owner. controller: true, without blockOwnerDeletion (same as kubectl).
const ownerOf = (cronJob: unknown) => ({
  apiVersion: "batch/v1",
  kind: "CronJob",
  name: text(record(record(cronJob).metadata).name),
  uid: uidOf(cronJob),
  controller: true,
})

const ownedNote = (cronJob: unknown) =>
  `The job belongs to CronJob ${ownerOf(cronJob).name} and counts toward its history limits. To create it in another namespace, remove metadata.ownerReferences first, or the job is deleted.`

export function startFromCronJob(
  cronJob: unknown,
  {
    suffix,
    jobs,
    unsaved,
  }: { suffix: string; jobs: RunningJobs; unsaved: boolean },
): CreateStart {
  const { name, namespace } = record(record(cronJob).metadata)
  const template = record(record(record(cronJob).spec).jobTemplate)
  const { labels, annotations } = record(template.metadata)
  const { manifest, removed, notes } = forCreate({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      name: manualJobName(text(name), suffix),
      namespace,
      ...(isRecord(labels) && { labels }),
      annotations: { ...MANUAL, ...record(annotations) },
    },
    spec: template.spec,
  })
  return {
    manifest: withOwner(manifest, cronJob),
    removed,
    notes: [
      ...runningNotes(cronJob, jobs),
      ownedNote(cronJob),
      ...notes,
      ...(unsaved ? [UNSAVED] : []),
    ],
  }
}

// The result of checking the owner of a finished Job. none means the owner is not a CronJob, or
// there is no owner.
export type JobOwner =
  | { kind: "none" }
  | { kind: "current"; cronJob: unknown; jobs: RunningJobs }
  // Gone, or recreated as a different object with the same name.
  | { kind: "gone"; name: string }
  | { kind: "unread"; name: string; error: string }

export function startFromJob(
  job: unknown,
  {
    suffix,
    owner,
    unsaved,
  }: { suffix: string; owner: JobOwner; unsaved: boolean },
): CreateStart {
  const { manifest, removed, notes } = forCreate(job)
  const { name, annotations, ...metadata } = record(record(manifest).metadata)
  const { [SCHEDULED_AT]: scheduled, ...kept } = record(annotations)
  const marks = {
    ...kept,
    ...(owner.kind === "current" && MANUAL),
  }
  const spec = record(record(manifest).spec)
  const fresh = {
    ...record(manifest),
    metadata: {
      name: manualJobName(text(name), suffix),
      ...metadata,
      ...(Object.keys(marks).length > 0 && { annotations: marks }),
    },
  }
  return {
    manifest:
      owner.kind === "current" ? withOwner(fresh, owner.cronJob) : fresh,
    removed: [
      // Re-added references are not counted among the removed fields.
      ...removed.filter(
        (field) =>
          owner.kind !== "current" || field !== "metadata.ownerReferences",
      ),
      ...(scheduled === undefined
        ? []
        : [`metadata.annotations[${SCHEDULED_AT}]`]),
    ],
    notes: [
      ...(owner.kind === "current"
        ? [...runningNotes(owner.cronJob, owner.jobs), ownedNote(owner.cronJob)]
        : owner.kind === "gone"
          ? [
              `CronJob ${owner.name}, which created the original job, no longer exists, so the new job has no owner.`,
            ]
          : owner.kind === "unread"
            ? [
                `CronJob ${owner.name} could not be checked, so the new job has no owner: ${owner.error}`,
              ]
            : []),
      ...(owner.kind !== "current" && spec.ttlSecondsAfterFinished === undefined
        ? ["Nothing deletes the new job after it finishes."]
        : []),
      ...(spec.manualSelector === true
        ? [
            "The job sets manualSelector. Change its selector and labels, or it also counts the pods of the original job.",
          ]
        : []),
      ...managedCopyNotes(job),
      ...notes,
      ...(unsaved ? [UNSAVED] : []),
    ],
  }
}

const withOwner = (manifest: unknown, cronJob: unknown) => ({
  ...record(manifest),
  metadata: {
    ...record(record(manifest).metadata),
    ownerReferences: [ownerOf(cronJob)],
  },
})

// Whether it is about to create in another namespace while keeping the owner reference. namespace
// is the actual destination. If not written in the body, it is the default namespace.
export const losesOwner = (
  start: unknown,
  written: unknown,
  namespace: string | null,
): boolean => {
  const before = record(record(start).metadata)
  const after = record(record(written).metadata)
  return (
    Array.isArray(after.ownerReferences) &&
    after.ownerReferences.length > 0 &&
    typeof before.namespace === "string" &&
    namespace !== null &&
    namespace !== before.namespace
  )
}
