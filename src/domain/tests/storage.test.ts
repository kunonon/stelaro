import { expect, it } from "vitest"
import type { Check } from "@/domain/references"
import {
  type ClaimFacts,
  claimOf,
  claimReasons,
  claimsOfTemplate,
  locationLines,
  nodePlaceOf,
  podsUsing,
  reclaimText,
  storageClassLines,
  templateOf,
  volumeOf,
} from "@/domain/storage"

type Fields = Record<string, unknown>
const claim = (spec: Fields = {}, status: Fields = {}, metadata: Fields = {}) =>
  claimOf({
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: { name: "data", namespace: "shop", uid: "u1", ...metadata },
    spec: {
      accessModes: ["ReadWriteOnce"],
      resources: { requests: { storage: "10Gi" } },
      storageClassName: "fast",
      ...spec,
    },
    status: { phase: "Pending", ...status },
  })
const found = (object: unknown): Check => ({ state: "found", object })
const facts = (extra: Partial<ClaimFacts> = {}): ClaimFacts => ({
  volume: { state: "unchecked" },
  storageClass: { state: "unchecked" },
  pods: [],
  podsNote: "",
  ...extra,
})
const WAITS = found({
  provisioner: "ebs.csi.aws.com",
  volumeBindingMode: "WaitForFirstConsumer",
})
const NOW = found({ provisioner: "ebs.csi.aws.com" })
const selected = {
  annotations: { "volume.kubernetes.io/selected-node": "n1" },
}

it("Pending reasons are only what can be said from facts that were read", () => {
  const reasons = (
    of: Parameters<typeof claim>,
    extra: Partial<ClaimFacts> = {},
  ) => claimReasons(claim(...of), facts(extra))
  const waiting =
    "StorageClass fast waits for a Pod that uses this claim before it chooses a volume."
  expect(reasons([], { storageClass: WAITS })).toEqual([
    waiting,
    "No Pod uses this claim yet.",
  ])
  expect(
    reasons([], {
      storageClass: WAITS,
      pods: [{ name: "web", deleting: false }],
    }),
  ).toEqual([
    waiting,
    "Used by web.",
    "No node has been selected for this claim yet.",
  ])
  // If Pods are unreadable or only partly read, do not say no Pod uses it.
  expect(
    reasons([], {
      storageClass: WAITS,
      pods: null,
      podsNote: "Could not read Pods: forbidden",
    }),
  ).toEqual([waiting, "Could not read Pods: forbidden"])
  expect(
    reasons([], { storageClass: WAITS, podsNote: "Only the first 5,000" }),
  ).toEqual([waiting, "Only the first 5,000"])
  expect(reasons([{}, {}, selected], { storageClass: WAITS })).toEqual([
    "Node n1 was selected for this claim.",
    "No volume from ebs.csi.aws.com is bound to this claim yet.",
  ])
  expect(reasons([], { storageClass: NOW })).toEqual([
    "No volume from ebs.csi.aws.com is bound to this claim yet.",
  ])
  expect(
    reasons([], {
      storageClass: found({ provisioner: "kubernetes.io/no-provisioner" }),
    })[0],
  ).toMatch(/^StorageClass fast does not create volumes/)
  expect(reasons([], { storageClass: { state: "missing" } })).toEqual([
    "StorageClass fast does not exist.",
  ])
  // Do not guess reasons from an unreadable StorageClass.
  expect(
    reasons([], { storageClass: { state: "unknown", reason: "forbidden" } }),
  ).toEqual([])
  expect(reasons([{ storageClassName: undefined }])[0]).toMatch(
    /does not name a StorageClass/,
  )
  expect(reasons([{ storageClassName: "" }])[0]).toMatch(
    /asks for no StorageClass/,
  )
})

it("when stuck unbound while naming a PersistentVolume, writes facts about that PersistentVolume", () => {
  const named = claim({ volumeName: "pv1" })
  const reason = (volume: Check) => claimReasons(named, facts({ volume }))
  expect(reason({ state: "missing" })).toEqual([
    "PersistentVolume pv1, named in this claim, does not exist.",
  ])
  expect(
    reason(
      found({
        spec: { claimRef: { namespace: "other", name: "db", uid: "u9" } },
      }),
    ),
  ).toEqual(["PersistentVolume pv1 is bound to other/db."])
  expect(
    reason(
      found({
        spec: { claimRef: { namespace: "shop", name: "data", uid: "u0" } },
      }),
    ),
  ).toEqual([
    "PersistentVolume pv1 is bound to shop/data, an earlier claim with this name.",
  ])
  expect(reason({ state: "unknown", reason: "forbidden" })).toEqual([
    "This claim names PersistentVolume pv1, but they are not bound yet.",
  ])
})

it("while awaiting deletion, shows the finalizers and the names of Pods using it", () => {
  const deleting = claim(
    {},
    { phase: "Bound" },
    {
      deletionTimestamp: "2026-12-01T00:00:00Z",
      finalizers: ["kubernetes.io/pvc-protection"],
    },
  )
  expect(
    claimReasons(deleting, facts({ pods: [{ name: "web", deleting: true }] })),
  ).toEqual([
    "Waiting for these finalizers to be removed: kubernetes.io/pvc-protection.",
    "Used by web (terminating).",
    "kubernetes.io/pvc-protection stays until those Pods stop using this claim.",
  ])
  expect(
    claimReasons(
      deleting,
      facts({ pods: null, podsNote: "Could not read Pods: forbidden" }),
    )[1],
  ).toBe("Could not read Pods: forbidden")
})

it("shows Lost and bound without a PersistentVolume, not saying missing if merely unreadable", () => {
  const lost = claim({ volumeName: "pv1" }, { phase: "Lost" })
  expect(claimReasons(lost, facts({ volume: { state: "missing" } }))).toEqual([
    "PersistentVolume pv1 no longer exists.",
  ])
  expect(
    claimReasons(
      lost,
      facts({ volume: { state: "unknown", reason: "forbidden" } }),
    ),
  ).toEqual(["The cluster reports that this claim lost PersistentVolume pv1."])
  const bound = claim({ volumeName: "pv1" }, { phase: "Bound" })
  expect(claimReasons(bound, facts({ volume: { state: "missing" } }))).toEqual([
    "PersistentVolume pv1 no longer exists.",
  ])
  expect(claimReasons(bound, facts())).toEqual([])
})

it("shows a location only for hostPath, local and NFS", () => {
  const lines = (spec: Fields) => locationLines(volumeOf({ spec }))
  const nodeAffinity = {
    required: {
      nodeSelectorTerms: [
        {
          matchExpressions: [
            { key: "kubernetes.io/hostname", operator: "In", values: ["n1"] },
          ],
        },
      ],
    },
  }
  expect(lines({ local: { path: "/data" }, nodeAffinity })).toEqual([
    "Directory /data",
    "On nodes with kubernetes.io/hostname=n1",
  ])
  expect(lines({ hostPath: { path: "/data" } })).toEqual([
    "Directory /data",
    "The PersistentVolume does not say which node it is on.",
  ])
  expect(lines({ nfs: { server: "10.0.0.1", path: "/x" } })).toEqual([
    "NFS 10.0.0.1:/x",
  ])
  expect(lines({ csi: { driver: "d", volumeHandle: "h" } })).toEqual([])
})

it("for Delete says the storage is erased too, and says nothing for unknown policies", () => {
  expect(reclaimText("Delete")).toMatch(/also deletes the PersistentVolume/)
  expect(reclaimText("Retain")).toMatch(/are kept/)
  expect(reclaimText("Recycle")).toBe("")
})

it("treats expansion as allowed only when StorageClass explicitly says true", () => {
  expect(storageClassLines({ provisioner: "p" })).toEqual([
    "Provisioner: p",
    "Binding: immediate",
    "Expansion: not allowed",
  ])
  expect(
    storageClassLines({
      provisioner: "p",
      volumeBindingMode: "WaitForFirstConsumer",
      allowVolumeExpansion: true,
    }),
  ).toEqual([
    "Provisioner: p",
    "Binding: waits for the first Pod",
    "Expansion: allowed",
  ])
})

const pod = (name: string, claimName: string, extra: Fields = {}) => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name, ...(extra.metadata as Fields) },
  spec: {
    containers: [{ name: "app" }],
    volumes: [{ name: "v", persistentVolumeClaim: { claimName } }],
  },
  status: { phase: "Running", ...(extra.status as Fields) },
})

it("removes finished Pods from users, keeping terminating ones", () => {
  expect(
    podsUsing("data", [
      pod("web", "data"),
      pod("old", "data", {
        metadata: { deletionTimestamp: "2026-12-01T00:00:00Z" },
      }),
      pod("done", "data", { status: { phase: "Succeeded" } }),
      pod("other", "logs"),
    ]),
  ).toEqual([
    { name: "web", deleting: false },
    { name: "old", deleting: true },
  ])
})

const db = {
  kind: "StatefulSet",
  metadata: { name: "db" },
  spec: {
    volumeClaimTemplates: [
      {
        metadata: { name: "data" },
        spec: { resources: { requests: { storage: "10Gi" } } },
      },
    ],
  },
}

it("treats PVCs as the same template only when named 'template-StatefulSet-ordinal', sorted by ordinal", () => {
  const template = templateOf("data-db-2", [{ kind: "Deployment" }, db])
  expect(template).toEqual({ set: "db", template: "data", size: "10Gi" })
  expect(templateOf("data-db", [db])).toBeNull()
  expect(templateOf("data-db-02", [db])).toBeNull()
  const names = ["data-db-10", "data-db-2", "data-db-x", "data-web-0"]
  expect(
    template &&
      claimsOfTemplate(
        template,
        names.map((name) => ({ metadata: { name } })),
      ).map(({ name }) => name),
  ).toEqual(["data-db-2", "data-db-10"])
})

it("reads Node Ready, cordon and taints; without Ready it is unknown", () => {
  expect(
    nodePlaceOf({
      metadata: { name: "n1", labels: { zone: "a" } },
      spec: {
        unschedulable: true,
        taints: [
          { key: "a", value: "b", effect: "NoSchedule" },
          { key: "c", effect: "NoExecute" },
        ],
      },
      status: { conditions: [{ type: "Ready", status: "False" }] },
    }),
  ).toEqual({
    name: "n1",
    labels: { zone: "a" },
    ready: "Not ready",
    cordoned: true,
    taints: ["a=b:NoSchedule", "c:NoExecute"],
  })
  expect(nodePlaceOf({ metadata: { name: "n2" } }).ready).toBe("Unknown")
})
