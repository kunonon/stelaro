import { expect, it } from "vitest"
import {
  classChoices,
  deletionPolicyText,
  driverOf,
  readAgain,
  type SnapshotLine,
  snapshotBlocker,
  snapshotLines,
  snapshotName,
  snapshotSourceOf,
  startRestore,
  startSnapshot,
} from "@/domain/claim-snapshots"
import type { Check } from "@/domain/references"
import { claimOf, volumeOf } from "@/domain/storage"

type Fields = Record<string, unknown>
const found = (object: unknown): Check => ({ state: "found", object })
const pvc = {
  apiVersion: "v1",
  kind: "PersistentVolumeClaim",
  metadata: {
    name: "data",
    namespace: "shop",
    creationTimestamp: "2026-12-10T00:00:00Z",
    annotations: { "pv.kubernetes.io/bind-completed": "yes" },
  },
  spec: {
    accessModes: ["ReadWriteOnce"],
    resources: { requests: { storage: "10Gi" } },
    storageClassName: "fast",
    volumeMode: "Block",
    volumeName: "pv1",
  },
  status: { phase: "Bound", capacity: { storage: "10Gi" } },
}
const snapshot = (
  name: string,
  created: string,
  status: Fields = {},
  claim = "data",
) => ({
  metadata: { name, uid: `u-${name}`, creationTimestamp: created },
  spec: {
    source: { persistentVolumeClaimName: claim },
    volumeSnapshotClassName: "csi",
  },
  status,
})
const line = (extra: Partial<SnapshotLine> = {}): SnapshotLine => ({
  key: "s1",
  name: "s1",
  created: "2026-12-11T00:00:00Z",
  ready: true,
  size: "10Gi",
  className: "csi",
  error: "",
  earlier: false,
  ...extra,
})

it("lists this PVC's snapshots newest first, marking unreported, errored and earlier same-named PVC ones", () => {
  const lines = snapshotLines(claimOf(pvc), [
    snapshot("old", "2026-12-01T00:00:00Z", { readyToUse: true }),
    snapshot("new", "2026-12-12T00:00:00Z"),
    snapshot("bad", "2026-12-11T00:00:00Z", {
      readyToUse: false,
      error: { message: "quota" },
    }),
    snapshot("other", "2026-12-12T00:00:00Z", {}, "logs"),
  ])
  expect(lines).toMatchObject([
    { name: "new", ready: null, error: "", earlier: false },
    { name: "bad", ready: false, error: "quota", earlier: false },
    { name: "old", ready: true, earlier: true },
  ])
  // Even after an error, keeps reading with a longer interval until it becomes usable. What stopped
  // changing with nothing reported is not read.
  expect(readAgain(lines, false)).toBe("10s")
  expect(readAgain(lines, true)).toBe("60s")
  expect(readAgain(lines.slice(0, 1), true)).toBeNull()
  expect(readAgain(lines.slice(1), false)).toBe("60s")
  expect(readAgain(lines.slice(2), false)).toBeNull()
})

it("decides the driver from the PV's CSI, else the provisioner, without guessing from built-in ones", () => {
  const none: Check = { state: "unknown", reason: "forbidden" }
  const csi = found({ spec: { csi: { driver: "ebs.csi.aws.com" } } })
  expect(driverOf(csi, none)).toBe("ebs.csi.aws.com")
  expect(driverOf(none, found({ provisioner: "pd.csi.storage.gke.io" }))).toBe(
    "pd.csi.storage.gke.io",
  )
  expect(driverOf(none, found({ provisioner: "kubernetes.io/aws-ebs" }))).toBe(
    "",
  )
  expect(driverOf(none, none)).toBe("")
})

it("cannot take one for hostPath, local, NFS or an unbound PVC", () => {
  const claim = claimOf(pvc)
  const volume = (spec: Fields) => volumeOf({ spec })
  expect(snapshotBlocker(claim, volume({ csi: { driver: "d" } }))).toBeNull()
  expect(snapshotBlocker(claim, null)).toBeNull()
  expect(snapshotBlocker(claim, volume({ local: { path: "/x" } }))).toMatch(
    /not provided by a CSI driver/,
  )
  expect(
    snapshotBlocker(claimOf({ ...pvc, status: { phase: "Pending" } }), null),
  ).toMatch(/not bound/)
})

it("offers only classes matching the driver, default first. Offers all if the driver is unknown", () => {
  const classes = [
    { metadata: { name: "a" }, driver: "d1", deletionPolicy: "Delete" },
    { metadata: { name: "b" }, driver: "d2", deletionPolicy: "Retain" },
    {
      metadata: {
        name: "c",
        annotations: {
          "snapshot.storage.kubernetes.io/is-default-class": "true",
        },
      },
      driver: "d1",
      deletionPolicy: "Retain",
    },
  ]
  const names = (driver: string) =>
    classChoices(classes, driver).map(({ name }) => name)
  expect(names("d1")).toEqual(["c", "a"])
  expect(names("")).toEqual(["c", "a", "b"])
  expect(names("d3")).toEqual([])
  expect(deletionPolicyText("Delete")).toMatch(/also deletes/)
  expect(deletionPolicyText("Retain")).toMatch(/is kept/)
  expect(deletionPolicyText("")).toMatch(/could not be read/)
})

it("the body to take has the PVC name and class, built with the version in the cluster", () => {
  const kind = {
    group: "snapshot.storage.k8s.io",
    version: "v1",
    kind: "VolumeSnapshot",
    plural: "volumesnapshots",
    namespaced: true,
    label: "VolumeSnapshot",
  }
  expect(snapshotName("data", new Date("2026-12-23T10:15:00.123Z"))).toBe(
    "data-20261223-101500",
  )
  expect(
    startSnapshot(kind, {
      claim: "data",
      namespace: "shop",
      name: "s1",
      className: "csi",
    }).manifest,
  ).toEqual({
    apiVersion: "snapshot.storage.k8s.io/v1",
    kind: "VolumeSnapshot",
    metadata: { name: "s1", namespace: "shop" },
    spec: {
      volumeSnapshotClassName: "csi",
      source: { persistentVolumeClaimName: "data" },
    },
  })
})

it("the restore body copies only the values that define storage, not the binding", () => {
  const start = startRestore(pvc, line({ size: "12Gi" }), {
    namespace: "shop",
    storageClass: found({ volumeBindingMode: "WaitForFirstConsumer" }),
  })
  expect(start.manifest).toEqual({
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: { name: "data-restore", namespace: "shop" },
    spec: {
      accessModes: ["ReadWriteOnce"],
      storageClassName: "fast",
      volumeMode: "Block",
      resources: { requests: { storage: "12Gi" } },
      dataSource: {
        apiGroup: "snapshot.storage.k8s.io",
        kind: "VolumeSnapshot",
        name: "s1",
      },
    },
  })
  expect(start.notes.join("\n")).toMatch(/until a Pod uses it/)
  expect(snapshotSourceOf(start.manifest)).toBe("s1")
  expect(snapshotSourceOf(pvc)).toBe("")
})

it("restore capacity is the larger of request and snapshot, and notes if size is unreported or unusable", () => {
  const sizeOf = (snapshot: SnapshotLine) => {
    const { manifest, notes } = startRestore(pvc, snapshot, {
      namespace: "shop",
      storageClass: { state: "unchecked" },
    })
    const { spec } = manifest as {
      spec: { resources: { requests: { storage: string } } }
    }
    return [spec.resources.requests.storage, notes.join("\n")]
  }
  expect(sizeOf(line({ size: "5Gi" }))[0]).toBe("10Gi")
  const [size, notes] = sizeOf(line({ size: "", ready: null }))
  expect(size).toBe("10Gi")
  expect(notes).toMatch(/has not reported its size/)
  expect(notes).toMatch(/not reported as ready to use/)
})
