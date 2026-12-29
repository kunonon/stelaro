// Values read from PersistentVolumeClaim, PersistentVolume, StorageClass and VolumeAttachment, and
// what can be said from them. Only facts that were read become text; the unreadable is stated as
// unreadable.
import { list, record, text, texts } from "@/domain/json"
import { nodeSelectorText, type PlacedNode } from "@/domain/node-selector"
import {
  type Check,
  claimOrdinal,
  claimTemplatesOf,
  isFinished,
  referencesOf,
} from "@/domain/references"

const NAMED = ["apiVersion", "kind", "metadata/name", "metadata/uid"]
const SELECTED_NODE = "volume.kubernetes.io/selected-node"
const PROTECTION = "kubernetes.io/pvc-protection"
const NO_PROVISIONER = "kubernetes.io/no-provisioner"

// Fields requested from readObject and readObjects.
export const CLAIM_FIELDS: readonly string[] = [
  ...NAMED,
  "metadata/creationTimestamp",
  "metadata/deletionTimestamp",
  "metadata/finalizers",
  `metadata/annotations/${SELECTED_NODE.replace("/", "~1")}`,
  "spec",
  "status",
]
export const VOLUME_FIELDS: readonly string[] = [
  ...NAMED,
  "metadata/annotations/pv.kubernetes.io~1migrated-to",
  ...[
    "accessModes",
    "capacity",
    "claimRef",
    "csi/driver",
    "hostPath",
    "local",
    "nfs",
    "nodeAffinity",
    "persistentVolumeReclaimPolicy",
  ].map((field) => `spec/${field}`),
  "status/phase",
]
export const STORAGE_CLASS_FIELDS: readonly string[] = [
  ...NAMED,
  "provisioner",
  "reclaimPolicy",
  "volumeBindingMode",
  "allowVolumeExpansion",
]
export const ATTACHMENT_FIELDS: readonly string[] = [
  ...NAMED,
  "spec/nodeName",
  "spec/source/persistentVolumeName",
  "status/attached",
  "status/attachError",
  "status/detachError",
]
export const NODE_PLACE_FIELDS: readonly string[] = [
  ...NAMED,
  "metadata/labels",
  "spec/unschedulable",
  "spec/taints",
  "status/conditions/type",
  "status/conditions/status",
]

export interface Claim {
  name: string
  uid: string
  phase: string
  deleting: boolean
  created: string
  finalizers: string[]
  // Requested and current capacity. Empty if none.
  requested: string
  capacity: string
  volume: string
  // null means unwritten. An empty string means it is written to use no class.
  storageClass: string | null
  accessModes: string[]
  selectedNode: string
}

export function claimOf(object: unknown): Claim {
  const { metadata, spec, status } = record(object)
  const meta = record(metadata)
  const { storageClassName, volumeName, resources, accessModes } = record(spec)
  const bound = texts(record(status).accessModes)
  return {
    name: text(meta.name),
    uid: text(meta.uid),
    phase: text(record(status).phase),
    deleting: text(meta.deletionTimestamp) !== "",
    created: text(meta.creationTimestamp),
    finalizers: texts(meta.finalizers),
    requested: text(record(record(resources).requests).storage),
    capacity: text(record(record(status).capacity).storage),
    volume: text(volumeName),
    storageClass:
      typeof storageClassName === "string" ? storageClassName : null,
    accessModes: bound.length > 0 ? bound : texts(accessModes),
    selectedNode: text(record(meta.annotations)[SELECTED_NODE]),
  }
}

export interface Volume {
  phase: string
  reclaimPolicy: string
  accessModes: string[]
  // The CSI driver. Empty if not CSI or unknown.
  driver: string
  // Only for kinds whose location is known (hostPath, local, NFS). CSI volumes have no location.
  location: { kind: "node" | "nfs"; text: string } | null
  // Condition of usable Nodes. null if none.
  nodeSelector: unknown
  // The bound PersistentVolumeClaim.
  claim: { namespace: string; name: string; uid: string } | null
}

export function volumeOf(object: unknown): Volume {
  const { metadata, spec: raw, status } = record(object)
  const spec = record(raw)
  const { hostPath, local, nfs, claimRef } = spec
  const path = text(record(hostPath).path) || text(record(local).path)
  const server = text(record(nfs).server)
  const owner = record(claimRef)
  return {
    phase: text(record(status).phase),
    reclaimPolicy: text(spec.persistentVolumeReclaimPolicy),
    accessModes: texts(spec.accessModes),
    driver:
      text(record(spec.csi).driver) ||
      text(
        record(record(metadata).annotations)["pv.kubernetes.io/migrated-to"],
      ),
    location: path
      ? { kind: "node", text: path }
      : server
        ? { kind: "nfs", text: `${server}:${text(record(nfs).path)}` }
        : null,
    nodeSelector: record(spec.nodeAffinity).required ?? null,
    claim: text(owner.name)
      ? {
          namespace: text(owner.namespace),
          name: text(owner.name),
          uid: text(owner.uid),
        }
      : null,
  }
}

// Location lines. Empty for volumes without a location.
export function locationLines({ location, nodeSelector }: Volume): string[] {
  if (!location) return []
  if (location.kind === "nfs") return [`NFS ${location.text}`]
  const nodes = nodeSelectorText(nodeSelector)
  return [
    `Directory ${location.text}`,
    nodes
      ? `On nodes with ${nodes}`
      : "The PersistentVolume does not say which node it is on.",
  ]
}

// What happens to data when the PersistentVolumeClaim is deleted. The driver does the actual
// deletion, so write only what the settings determine.
export function reclaimText(policy: string): string {
  switch (policy) {
    case "Delete":
      return "Deleting this claim also deletes the PersistentVolume and the storage behind it."
    case "Retain":
      return "The PersistentVolume and its data are kept when this claim is deleted."
    default:
      return ""
  }
}

export interface ClaimPod {
  name: string
  deleting: boolean
}

// The mark on the PersistentVolumeClaim status.
export function claimTone({
  phase,
  deleting,
}: Claim): "ok" | "progressing" | "failing" | "idle" {
  if (deleting || phase === "Pending") return "progressing"
  return phase === "Bound" ? "ok" : phase === "Lost" ? "failing" : "idle"
}

// Pods using the PersistentVolumeClaim. Excludes finished Pods and keeps terminating ones that keep
// using it until they finish.
export const podsUsing = (
  claim: string,
  pods: readonly unknown[],
): ClaimPod[] =>
  pods
    .filter(
      (pod) =>
        !isFinished(pod) &&
        referencesOf(pod).some(
          ({ kind, name }) =>
            kind === "PersistentVolumeClaim" && name === claim,
        ),
    )
    .map((pod) => {
      const metadata = record(record(pod).metadata)
      return {
        name: text(metadata.name),
        deleting: text(metadata.deletionTimestamp) !== "",
      }
    })

export const claimPodText = ({ name, deleting }: ClaimPod): string =>
  deleting ? `${name} (terminating)` : name

// What was read. If pods is null, not read yet or unreadable (reason in podsNote).
export interface ClaimFacts {
  volume: Check
  storageClass: Check
  pods: readonly ClaimPod[] | null
  podsNote: string
}

// Text for using Pods. When unreadable or only partly read, do not say none.
function podsText({ pods, podsNote }: ClaimFacts, none: string): string[] {
  if (pods && pods.length > 0)
    return [`Used by ${pods.map(claimPodText).join(", ")}.`]
  if (podsNote) return [podsNote]
  return pods ? [none] : []
}

// Text when the PersistentVolume is bound to another PersistentVolumeClaim. Empty if not different.
function boundElsewhere(claim: Claim, volume: Check): string {
  const owner = volume.state === "found" ? volumeOf(volume.object).claim : null
  if (
    !owner ||
    owner.uid === claim.uid ||
    (!owner.uid && owner.name === claim.name)
  )
    return ""
  return `PersistentVolume ${claim.volume} is bound to ${owner.namespace}/${owner.name}${owner.name === claim.name ? ", an earlier claim with this name" : ""}.`
}

// Why it is in its current state. Empty if Bound with nothing unusual.
export function claimReasons(claim: Claim, facts: ClaimFacts): string[] {
  return [
    ...(claim.deleting ? terminatingReasons(claim, facts) : []),
    ...(claim.phase === "Pending" && !claim.deleting
      ? pendingReasons(claim, facts)
      : []),
    ...(claim.phase === "Lost"
      ? [
          facts.volume.state === "missing"
            ? `PersistentVolume ${claim.volume} no longer exists.`
            : boundElsewhere(claim, facts.volume) ||
              `The cluster reports that this claim lost PersistentVolume ${claim.volume}.`,
        ]
      : []),
    ...(claim.phase === "Bound" && facts.volume.state === "missing"
      ? [`PersistentVolume ${claim.volume} no longer exists.`]
      : []),
  ]
}

function terminatingReasons(claim: Claim, facts: ClaimFacts): string[] {
  if (claim.finalizers.length === 0) return []
  const guarded = claim.finalizers.includes(PROTECTION)
  return [
    `Waiting for these finalizers to be removed: ${claim.finalizers.join(", ")}.`,
    ...(guarded
      ? [
          ...podsText(facts, "No Pod that uses this claim was found."),
          ...(facts.pods && facts.pods.length > 0
            ? [`${PROTECTION} stays until those Pods stop using this claim.`]
            : []),
        ]
      : []),
  ]
}

function pendingReasons(claim: Claim, facts: ClaimFacts): string[] {
  const { volume, storageClass } = facts
  const named = claim.storageClass
  if (claim.volume)
    return [
      volume.state === "missing"
        ? `PersistentVolume ${claim.volume}, named in this claim, does not exist.`
        : boundElsewhere(claim, volume) ||
          `This claim names PersistentVolume ${claim.volume}, but they are not bound yet.`,
    ]
  if (named === null)
    return [
      "This claim does not name a StorageClass, and no default was filled in.",
    ]
  if (named === "")
    return [
      "This claim asks for no StorageClass, so it needs an existing PersistentVolume without one.",
    ]
  if (storageClass.state === "missing")
    return [`StorageClass ${named} does not exist.`]
  if (storageClass.state !== "found") return []
  const { provisioner, volumeBindingMode } = record(storageClass.object)
  const waits = volumeBindingMode === "WaitForFirstConsumer"
  if (waits && !claim.selectedNode)
    return [
      `StorageClass ${named} waits for a Pod that uses this claim before it chooses a volume.`,
      ...podsText(facts, "No Pod uses this claim yet."),
      ...(facts.pods && facts.pods.length > 0
        ? ["No node has been selected for this claim yet."]
        : []),
    ]
  if (provisioner === NO_PROVISIONER)
    return [
      `StorageClass ${named} does not create volumes. This claim needs an existing PersistentVolume that matches it.`,
    ]
  return [
    ...(claim.selectedNode
      ? [`Node ${claim.selectedNode} was selected for this claim.`]
      : []),
    `No volume from ${text(provisioner)} is bound to this claim yet.`,
  ]
}

// StorageClass policies.
export function storageClassLines(storageClass: unknown): string[] {
  const { provisioner, volumeBindingMode, allowVolumeExpansion } =
    record(storageClass)
  return [
    `Provisioner: ${text(provisioner)}`,
    volumeBindingMode === "WaitForFirstConsumer"
      ? "Binding: waits for the first Pod"
      : "Binding: immediate",
    `Expansion: ${allowVolumeExpansion === true ? "allowed" : "not allowed"}`,
  ]
}

// The StatefulSet template that created the PersistentVolumeClaim.
export interface ClaimTemplate {
  set: string
  template: string
  size: string
}

export function templateOf(
  claim: string,
  workloads: readonly unknown[],
): ClaimTemplate | null {
  for (const workload of workloads) {
    const set = text(record(record(workload).metadata).name)
    for (const { name, size } of claimTemplatesOf(workload))
      if (claimOrdinal(claim, name, set) !== null)
        return { set, template: name, size }
  }
  return null
}

// Sorts PersistentVolumeClaims made from the same template by ordinal.
export const claimsOfTemplate = (
  { set, template }: ClaimTemplate,
  claims: readonly unknown[],
): Claim[] =>
  claims
    .flatMap((object) => {
      const claim = claimOf(object)
      const at = claimOrdinal(claim.name, template, set)
      return at === null ? [] : [{ claim, at }]
    })
    .sort((a, b) => a.at - b.at)
    .map(({ claim }) => claim)

export interface Attachment {
  volume: string
  node: string
  attached: boolean
  // The API message. Empty if none.
  attachError: string
  detachError: string
}

export function attachmentOf(object: unknown): Attachment {
  const { spec, status } = record(object)
  const { attached, attachError, detachError } = record(status)
  return {
    volume: text(record(record(spec).source).persistentVolumeName),
    node: text(record(spec).nodeName),
    attached: attached === true,
    attachError: text(record(attachError).message),
    detachError: text(record(detachError).message),
  }
}

export interface NodePlace extends PlacedNode {
  ready: "Ready" | "Not ready" | "Unknown"
  cordoned: boolean
  taints: string[]
}

export function nodePlaceOf(object: unknown): NodePlace {
  const { metadata, spec, status } = record(object)
  const ready = list(record(status).conditions)
    .map(record)
    .find(({ type }) => type === "Ready")?.status
  return {
    name: text(record(metadata).name),
    labels: record(record(metadata).labels) as Record<string, string>,
    ready:
      ready === "True" ? "Ready" : ready === "False" ? "Not ready" : "Unknown",
    cordoned: record(spec).unschedulable === true,
    taints: list(record(spec).taints)
      .map(record)
      .map(
        ({ key, value, effect }) =>
          `${text(key)}${text(value) && `=${text(value)}`}:${text(effect)}`,
      ),
  }
}

// Whether there is an access mode usable from any Node at once. If so, being attached to another
// Node is not a conflict.
export const isShared = (accessModes: readonly string[]): boolean =>
  accessModes.includes("ReadWriteMany") || accessModes.includes("ReadOnlyMany")
