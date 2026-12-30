import type { ObjectDeletion, RequestBatch } from "@/domain/change"
import { isRecord, list, record, text, texts } from "@/domain/json"
import { CHECKING_MANAGERS } from "@/domain/managed-by"
import { controllerOf } from "@/domain/owners"
import { foldNotes } from "@/domain/pod-removal"
import type { Check } from "@/domain/references"
import {
  ARGO_CD_KINDS,
  isSameKind,
  NAMESPACE_KIND,
  PERSISTENT_VOLUME_CLAIM_KIND,
  type ResourceKind,
} from "@/domain/resource"
import { reclaimText } from "@/domain/storage"

// The question asked before deleting a resource, and the follow-up after deletion. Pods are in
// pod-removal.ts.

// Delete owned objects too. Without the setting, a Job leaves its Pods behind.
export const deletionOf = (batch?: RequestBatch): ObjectDeletion => ({
  propagation: "background",
  purpose: "delete",
  ...(batch && { batch }),
})

export const isCrd = ({ group, kind }: ResourceKind) =>
  group === "apiextensions.k8s.io" && kind === "CustomResourceDefinition"

// Kinds whose contents or owned objects are lost with them, so the name is typed to confirm.
export const needsTypedName = (kind: ResourceKind): boolean =>
  isSameKind(kind, NAMESPACE_KIND) ||
  isSameKind(kind, PERSISTENT_VOLUME_CLAIM_KIND) ||
  isCrd(kind)

// The reason this kind cannot be deleted from this app. Null if it can be deleted. Argo CD is kept
// read-only (deleting can also remove the resources it manages).
export const deletionBlocker = (kind: ResourceKind): string | null =>
  ARGO_CD_KINDS.some(
    (argo) => argo.group === kind.group && argo.kind === kind.kind,
  )
    ? "Argo CD resources can't be deleted from this app. Use Argo CD or kubectl."
    : kind.deletable === false
      ? `The API does not support deleting ${kind.kind} resources.`
      : null

const WORKLOADS = [
  "apps/Deployment",
  "apps/StatefulSet",
  "apps/DaemonSet",
  "apps/ReplicaSet",
  "/ReplicationController",
  "batch/Job",
  "batch/CronJob",
]

export const isWorkload = ({ group, kind }: ResourceKind): boolean =>
  WORKLOADS.includes(`${group}/${kind}`)

export const isNode = ({ group, kind }: ResourceKind): boolean =>
  group === "" && kind === "Node"

export const nodeLossText = (count: number): string =>
  count === 1
    ? "The machine keeps running, but the pods on it are removed from the cluster."
    : "The machines keep running, but the pods on them are removed from the cluster."

// How deleting a StatefulSet treats the per-Pod PersistentVolumeClaims (Delete or Retain). Null if
// it creates no PersistentVolumeClaim.
export function whenDeletedOf(object: unknown): string | null {
  const spec = record(record(object).spec)
  return list(spec.volumeClaimTemplates).some(isRecord)
    ? text(record(spec.persistentVolumeClaimRetentionPolicy).whenDeleted) ||
        "Retain"
    : null
}

// Number of lines shown below the question.
const NOTE_LINES = 3

const metadataOf = (object: unknown) => record(record(object).metadata)
export const isDeleting = (object: unknown): boolean =>
  text(metadataOf(object).deletionTimestamp) !== ""

function claimNote(object: unknown, volume: Check): string {
  if (text(record(record(object).spec).volumeName) === "")
    return "No PersistentVolume is bound to this claim."
  if (volume.state === "unknown")
    return `Could not check whether the data is deleted: ${volume.reason}`
  if (volume.state === "missing")
    return "Its PersistentVolume no longer exists."
  if (volume.state !== "found") return "Checking whether the data is deleted…"
  return (
    reclaimText(
      text(record(record(volume.object).spec).persistentVolumeReclaimPolicy),
    ) || "Could not check whether the data is deleted."
  )
}

// What is deleted along with it, and what remains.
function lossNotes(kind: ResourceKind, object: unknown, volume: Check) {
  const spec = record(record(object).spec)
  if (isSameKind(kind, NAMESPACE_KIND))
    return ["Everything in this namespace is deleted with it."]
  if (isCrd(kind))
    return [
      `Every ${text(record(spec.names).kind) || "resource of this kind"} in the cluster is deleted with it.`,
    ]
  if (isSameKind(kind, PERSISTENT_VOLUME_CLAIM_KIND))
    return [claimNote(object, volume)]
  if (isNode(kind)) return [nodeLossText(1)]
  if (!isWorkload(kind)) return []
  const claims = kind.kind === "StatefulSet" ? whenDeletedOf(object) : null
  return [
    `${kind.kind === "CronJob" ? "Its jobs and pods" : "Its pods"} are deleted too.${
      claims === null
        ? ""
        : ` Its PersistentVolumeClaims are ${claims === "Delete" ? "deleted too" : "kept"}.`
    }`,
  ]
}

// Lines below the delete question, in this order: what cannot be undone, parties that may recreate
// it, and what it waits for (finalizers). managers holds the sentences about parties that may
// revert a change (managerNotes).
export function deletionNotes(
  kind: ResourceKind,
  object: unknown,
  { volume, managers }: { volume: Check; managers: readonly string[] },
): string[] {
  const owner = controllerOf(object)
  const known = managers.filter((note) => note !== CHECKING_MANAGERS)
  const finalizers = texts(metadataOf(object).finalizers)
  return foldNotes(
    [
      ...lossNotes(kind, object, volume),
      ...(known.length > 0
        ? known.map((note) => `${note}. It may be created again.`)
        : owner
          ? [
              `Controlled by ${owner.kind} ${owner.name}. It may be created again.`,
            ]
          : managers),
      ...(finalizers.length > 0
        ? [`It stays until its finalizers finish: ${finalizers.join(", ")}.`]
        : []),
    ],
    NOTE_LINES,
  )
}

// The sentence for when it remains after the request was accepted. A Namespace waits on the spec
// finalizers, not the metadata ones.
export function terminatingText(kind: ResourceKind, object: unknown): string {
  const waiting = [
    ...texts(metadataOf(object).finalizers),
    ...(isSameKind(kind, NAMESPACE_KIND)
      ? texts(record(record(object).spec).finalizers)
      : []),
  ]
  if (!isDeleting(object)) return "Waiting for the API server to delete it"
  return waiting.length === 0
    ? "Terminating"
    : `Terminating. Waiting for finalizers: ${waiting.join(", ")}`
}
