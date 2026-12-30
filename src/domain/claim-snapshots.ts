// VolumeSnapshots made from a PersistentVolumeClaim, the body to create one, and the body to
// restore.
import type { CreateStart } from "@/domain/create-start"
import { list, record, text } from "@/domain/json"
import { parseQuantity } from "@/domain/quantity"
import type { Check } from "@/domain/references"
import { apiVersionOf, type ResourceKind } from "@/domain/resource"
import { type Claim, claimOf, type Volume, volumeOf } from "@/domain/storage"

export const SNAPSHOT_GROUP = "snapshot.storage.k8s.io"
export const SNAPSHOT_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/uid",
  "metadata/creationTimestamp",
  "spec/source/persistentVolumeClaimName",
  "spec/volumeSnapshotClassName",
  "status/creationTime",
  "status/readyToUse",
  "status/restoreSize",
  "status/error/message",
]
export const SNAPSHOT_CLASS_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/annotations/snapshot.storage.kubernetes.io~1is-default-class",
  "driver",
  "deletionPolicy",
]

export interface SnapshotLine {
  key: string
  name: string
  // The time it was taken on the storage side. If not yet, the time the VolumeSnapshot was created.
  created: string
  // null means not reported yet.
  ready: boolean | null
  size: string
  className: string
  error: string
  // Whether it was taken from a different object of the same name created before the current
  // PersistentVolumeClaim.
  earlier: boolean
}

// VolumeSnapshots newest first. Excludes those of other PersistentVolumeClaims.
export const snapshotLines = (
  claim: Claim,
  snapshots: readonly unknown[],
): SnapshotLine[] =>
  snapshots
    .filter(
      (object) =>
        record(record(record(object).spec).source).persistentVolumeClaimName ===
        claim.name,
    )
    .map((object): SnapshotLine => {
      const { metadata, spec, status } = record(object)
      const meta = record(metadata)
      const { readyToUse, creationTime, restoreSize, error } = record(status)
      const made = text(meta.creationTimestamp)
      return {
        key: text(meta.uid) || text(meta.name),
        name: text(meta.name),
        created: text(creationTime) || made,
        ready: typeof readyToUse === "boolean" ? readyToUse : null,
        size: text(restoreSize),
        className: text(record(spec).volumeSnapshotClassName),
        error: text(record(error).message).trim(),
        earlier: Date.parse(made) < Date.parse(claim.created),
      }
    })
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created))

// The interval to keep reading while some are not yet usable. null if none.
// An error is the last one seen and may become usable after the controller retries, so keep reading
// with a longer interval.
// Ones that stopped changing with nothing reported (still) do not change by waiting, so they are
// not read.
export function readAgain(
  lines: readonly SnapshotLine[],
  still: boolean,
): "10s" | "60s" | null {
  const waiting = lines.filter(({ ready }) => ready !== true)
  if (!still && waiting.some(({ error }) => error === "")) return "10s"
  return waiting.some(({ error }) => error !== "") ? "60s" : null
}

// The CSI driver that handles the volume. Empty if unknown (do not make the user choose a class by
// guesswork).
// Those starting with kubernetes.io/ are built-ins from before CSI, and the name of the driver
// working in their place is not determined here.
export function driverOf(volume: Check, storageClass: Check): string {
  const driver = volume.state === "found" ? volumeOf(volume.object).driver : ""
  if (driver) return driver
  if (storageClass.state !== "found") return ""
  const provisioner = text(record(storageClass.object).provisioner)
  return provisioner.startsWith("kubernetes.io/") ? "" : provisioner
}

export function snapshotBlocker(
  claim: Claim,
  volume: Volume | null,
): string | null {
  if (claim.deleting) return "This claim is being deleted"
  if (claim.phase !== "Bound") return "This claim is not bound to a volume yet"
  // Kinds known not to be CSI. Others are not asserted.
  return volume?.location
    ? "This volume is not provided by a CSI driver, so it can't have snapshots"
    : null
}

export interface SnapshotClass {
  name: string
  driver: string
  deletionPolicy: string
  isDefault: boolean
}

// The selectable classes. If driver is known, only matching ones. The default ones are listed
// first.
export const classChoices = (
  classes: readonly unknown[],
  driver: string,
): SnapshotClass[] =>
  classes
    .map((object): SnapshotClass => {
      const { metadata, driver, deletionPolicy } = record(object)
      const { name, annotations } = record(metadata)
      return {
        name: text(name),
        driver: text(driver),
        deletionPolicy: text(deletionPolicy),
        isDefault:
          record(annotations)[
            "snapshot.storage.kubernetes.io/is-default-class"
          ] === "true",
      }
    })
    .filter((entry) => driver === "" || entry.driver === driver)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))

// What happens to what was taken when the VolumeSnapshot is deleted.
export function deletionPolicyText(policy: string): string {
  switch (policy) {
    case "Delete":
      return "Deleting the VolumeSnapshot also deletes the stored snapshot."
    case "Retain":
      return "The stored snapshot is kept when the VolumeSnapshot is deleted."
    default:
      return "Its deletion policy could not be read. It decides whether deleting the VolumeSnapshot also deletes the stored snapshot."
  }
}

// "data-20261223-101500". Kept within the name length limit (253 characters).
export const snapshotName = (claim: string, now: Date): string => {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-")
  return `${claim.slice(0, 230)}-${stamp.slice(0, 15)}`
}

export const startSnapshot = (
  kind: ResourceKind,
  {
    claim,
    namespace,
    name,
    className,
  }: { claim: string; namespace: string; name: string; className: string },
): CreateStart => ({
  manifest: {
    apiVersion: apiVersionOf(kind),
    kind: kind.kind,
    metadata: { name, namespace },
    spec: {
      volumeSnapshotClassName: className,
      source: { persistentVolumeClaimName: claim },
    },
  },
  removed: [],
  notes: [
    "Data that an application has not written to the volume yet is not in the snapshot.",
  ],
})

// The body to create a new PersistentVolumeClaim from a snapshot. Copies only the values that
// define storage from the original.
// The bound PersistentVolume, status and annotations are not copied (copying would point at the
// original volume).
export function startRestore(
  object: unknown,
  snapshot: SnapshotLine,
  { namespace, storageClass }: { namespace: string; storageClass: Check },
): CreateStart {
  const claim = claimOf(object)
  const spec = record(record(object).spec)
  const needed = parseQuantity(snapshot.size)
  const asked = parseQuantity(claim.requested)
  const size =
    needed !== null && (asked === null || needed > asked)
      ? snapshot.size
      : claim.requested
  const waits =
    storageClass.state === "found" &&
    record(storageClass.object).volumeBindingMode === "WaitForFirstConsumer"
  return {
    manifest: {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: { name: `${claim.name}-restore`, namespace },
      spec: {
        accessModes: list(spec.accessModes),
        ...(spec.storageClassName !== undefined && {
          storageClassName: spec.storageClassName,
        }),
        ...(spec.volumeMode !== undefined && { volumeMode: spec.volumeMode }),
        resources: { requests: { storage: size } },
        dataSource: {
          apiGroup: SNAPSHOT_GROUP,
          kind: "VolumeSnapshot",
          name: snapshot.name,
        },
      },
    },
    removed: [],
    notes: [
      snapshot.size
        ? `The size must be at least ${snapshot.size}, the size of the snapshot.`
        : "The snapshot has not reported its size. The new claim must be at least as large.",
      ...(snapshot.ready === true
        ? []
        : [
            "The snapshot is not reported as ready to use. The new claim stays Pending until it is.",
          ]),
      ...(waits
        ? [
            "The new claim stays Pending until a Pod uses it, because its StorageClass waits for the first Pod.",
          ]
        : []),
      "Labels and annotations of the original claim are not copied.",
    ],
  }
}

// The name of the VolumeSnapshot the created PersistentVolumeClaim was made from. Empty otherwise.
export function snapshotSourceOf(created: unknown): string {
  const { kind, spec } = record(created)
  const source = record(record(spec).dataSource)
  return kind === "PersistentVolumeClaim" &&
    source.kind === "VolumeSnapshot" &&
    source.apiGroup === SNAPSHOT_GROUP
    ? text(source.name)
    : ""
}
