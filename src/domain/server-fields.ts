// Fields written by the API server and controllers. Save comparison, diff text and new bodies use
// the same classification.
import { isServerField } from "@/domain/forecast"
import { isRecord, record, text } from "@/domain/json"
import { LAST_APPLIED } from "@/domain/manifest"
import { apiGroupOf } from "@/domain/resource"

// Annotations controllers write to count template revisions.
const CONTROLLER_ANNOTATIONS = [
  "deployment.kubernetes.io/revision",
  "deprecated.daemonset.template.generation",
]

// Whether the field keeps changing without the user writing it (status, version, time, controller
// annotations).
export const isControllerField = (path: readonly unknown[]): boolean =>
  isServerField(path) ||
  (path[0] === "metadata" &&
    path[1] === "annotations" &&
    CONTROLLER_ANNOTATIONS.includes(String(path[2])))

type Fields = Record<string, unknown>

const without = (
  value: unknown,
  drop: (key: string, value: unknown) => boolean,
) =>
  Object.fromEntries(
    Object.entries(record(value)).filter(([key, entry]) => !drop(key, entry)),
  )

// Filters fields in a map. A map that becomes empty is removed entirely.
function trimmed(
  owner: Fields,
  field: string,
  drop: (key: string) => boolean,
): Fields {
  if (!isRecord(owner[field])) return owner
  const rest = without(owner[field], drop)
  const { [field]: _, ...others } = owner
  return Object.keys(rest).length === 0 ? others : { ...owner, [field]: rest }
}

// The body for comparison, keeping only what a person wrote. Used for diffs between two revisions
// and restoring pre-save values. last-applied-configuration holds the whole previous body (possibly
// Secret plaintext), so it is removed.
export function withoutServerFields(object: unknown): unknown {
  if (!isRecord(object)) return object
  const { status: _, ...rest } = object
  if (!isRecord(rest.metadata)) return rest
  return {
    ...rest,
    metadata: trimmed(
      without(rest.metadata, (key) => isServerField(["metadata", key])),
      "annotations",
      (key) => key === LAST_APPLIED || CONTROLLER_ANNOTATIONS.includes(key),
    ),
  }
}

// Finalizers added by the API server and standard controllers. Left in a copy, nothing removes them
// and it may never be deletable.
const isSystemFinalizer = (name: unknown) =>
  /^(batch\.)?kubernetes\.io\//.test(text(name)) ||
  name === "foregroundDeletion" ||
  name === "orphan"

// Marks the Job controller puts on the object's selector and Pod labels. Left in a copy, the API
// server rejects it.
const JOB_LABELS = ["controller-uid", "job-name"].flatMap((name) => [
  name,
  `batch.kubernetes.io/${name}`,
])
// Marks owners put on Pods. Left in place, the former owner could adopt and delete the copied Pod.
const POD_LABELS = [
  ...JOB_LABELS,
  "pod-template-hash",
  "controller-revision-hash",
  "statefulset.kubernetes.io/pod-name",
]
const PVC_ANNOTATIONS =
  /^(pv\.kubernetes\.io\/|volume\.kubernetes\.io\/(selected-node|storage-provisioner)$|volume\.beta\.kubernetes\.io\/storage-provisioner$)/
const TOKEN_VOLUME = "kube-api-access-"

// Builds a body to create anew from what was read. removed lists the removed field names, notes
// says what cannot be created as is. Removes only values the API server or controllers decide, and
// values that would be rejected if reused or could break the original.
export function forCreate(object: unknown): {
  manifest: unknown
  removed: string[]
  notes: string[]
} {
  if (!isRecord(object)) return { manifest: object, removed: [], notes: [] }
  const removed = new Set<string>()
  const notes: string[] = []
  // Removes a field, keeping its name if removed.
  const cut = (
    owner: Fields,
    label: string,
    drop: (key: string, value: unknown) => boolean,
  ): Fields =>
    without(owner, (key, value) => {
      const gone = drop(key, value)
      if (gone) removed.add(label === "" ? key : `${label}.${key}`)
      return gone
    })
  // Removes fields of the owner[field] map.
  const cutIn = (
    owner: Fields,
    field: string,
    label: string,
    drop: (key: string) => boolean,
  ): Fields =>
    trimmed(owner, field, (key) => {
      const gone = drop(key)
      if (gone) removed.add(`${label}.${field}[${key}]`)
      return gone
    })

  const kind = `${apiGroupOf(text(object.apiVersion))}/${text(object.kind)}`
  const result = cut(object, "", (key) => key === "status")
  let metadata = cut(
    record(object.metadata),
    "metadata",
    (key) =>
      isServerField(["metadata", key]) ||
      key === "ownerReferences" ||
      key === "generateName",
  )
  metadata = cutIn(
    metadata,
    "annotations",
    "metadata",
    (key) =>
      key === LAST_APPLIED ||
      CONTROLLER_ANNOTATIONS.includes(key) ||
      (kind === "/PersistentVolumeClaim" && PVC_ANNOTATIONS.test(key)),
  )
  if (Array.isArray(metadata.finalizers)) {
    const { finalizers, ...rest } = metadata
    const kept = finalizers.filter((name) => !isSystemFinalizer(name))
    if (kept.length < finalizers.length) removed.add("metadata.finalizers")
    metadata = kept.length === 0 ? rest : { ...rest, finalizers: kept }
  }
  const labels = (owned: string[]) => {
    metadata = cutIn(metadata, "labels", "metadata", (key) =>
      owned.includes(key),
    )
  }
  let spec = isRecord(object.spec) ? object.spec : null
  switch (kind) {
    case "/Service":
      if (!spec) break
      spec = cut(
        spec,
        "spec",
        (key, value) =>
          // None (headless) is a setting the user chose.
          (key === "clusterIP" && value !== "None") ||
          (key === "clusterIPs" && record(object.spec).clusterIP !== "None") ||
          key === "healthCheckNodePort",
      )
      if (Array.isArray(spec.ports))
        spec = {
          ...spec,
          ports: spec.ports.map((port) =>
            isRecord(port)
              ? cut(port, "spec.ports", (key) => key === "nodePort")
              : port,
          ),
        }
      break
    case "batch/Job": {
      if (!spec || spec.manualSelector === true) break
      labels(JOB_LABELS)
      spec = cut(spec, "spec", (key) => key === "selector")
      const template = record(spec.template)
      if (isRecord(template.metadata))
        spec = {
          ...spec,
          template: {
            ...template,
            metadata: cutIn(
              template.metadata,
              "labels",
              "spec.template.metadata",
              (key) => JOB_LABELS.includes(key),
            ),
          },
        }
      break
    }
    case "/Pod":
      labels(POD_LABELS)
      if (spec)
        spec = withoutTokenVolumes(
          cut(
            spec,
            "spec",
            (key) =>
              key === "nodeName" ||
              key === "priority" ||
              key === "ephemeralContainers",
          ),
          () => removed.add("spec.volumes[kube-api-access]"),
        )
      break
    case "/PersistentVolumeClaim":
      if (spec) spec = cut(spec, "spec", (key) => key === "volumeName")
      break
    case "/PersistentVolume":
      if (spec && isRecord(spec.claimRef))
        spec = {
          ...spec,
          claimRef: cut(
            spec.claimRef,
            "spec.claimRef",
            (key) => key === "uid" || key === "resourceVersion",
          ),
        }
      break
    case "/Namespace":
      labels(["kubernetes.io/metadata.name"])
      if (spec) spec = cut(spec, "spec", (key) => key === "finalizers")
      if (spec && Object.keys(spec).length === 0) spec = null
      break
    case "/ServiceAccount":
      if ("secrets" in result) {
        removed.add("secrets")
        delete result.secrets
      }
      break
    case "/Secret":
      if (object.type === "kubernetes.io/service-account-token")
        notes.push(
          "A service account token Secret cannot be created from a copy. The API server issues its token.",
        )
      break
  }
  const { spec: _, ...others } = result
  return {
    manifest: { ...others, metadata, ...(spec ? { spec } : {}) },
    removed: [...removed],
    notes,
  }
}

// Removes the token volume and mounts the API server adds to Pods. Left in place, creation adds the
// same thing again.
function withoutTokenVolumes(spec: Fields, onRemoved: () => void): Fields {
  const isToken = (item: unknown) =>
    text(record(item).name).startsWith(TOKEN_VOLUME)
  const volumes = spec.volumes
  if (!Array.isArray(volumes) || !volumes.some(isToken)) return spec
  onRemoved()
  const kept = volumes.filter((volume) => !isToken(volume))
  const { volumes: _, ...rest } = spec
  const result: Fields = kept.length === 0 ? rest : { ...rest, volumes: kept }
  for (const field of ["containers", "initContainers"]) {
    const containers = result[field]
    if (!Array.isArray(containers)) continue
    result[field] = containers.map((container) => {
      if (!isRecord(container) || !Array.isArray(container.volumeMounts))
        return container
      const { volumeMounts, ...others } = container
      const mounts = volumeMounts.filter((mount) => !isToken(mount))
      return mounts.length === 0 ? others : { ...others, volumeMounts: mounts }
    })
  }
  return result
}
