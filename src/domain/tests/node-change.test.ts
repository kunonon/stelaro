import { expect, it } from "vitest"
import {
  cordonChange,
  isOutOfService,
  OUT_OF_SERVICE,
  outOfServiceChange,
} from "@/domain/node-change"
import { terminatingFacts } from "@/domain/node-pods"
import { type StuckReads, stuckLines } from "@/domain/node-stuck"
import { leftFacts, upgradeNode, versionGroups } from "@/domain/node-upgrade"
import { skewText } from "@/domain/version-skew"

const node = (taints?: unknown[]) => ({ spec: { taints } })
const GPU = { key: "gpu", value: "yes", effect: "NoSchedule" }

it("cordon writes true, and uncordon removes the field", () => {
  expect(cordonChange(true).patch.body).toEqual({
    spec: { unschedulable: true },
  })
  expect(cordonChange(false).patch.body).toEqual({
    spec: { unschedulable: null },
  })
})

it("replaces taints after matching the current array, keeping other taints", () => {
  expect(outOfServiceChange(node([GPU]), true)).toEqual({
    patch: {
      type: "json",
      body: [{ op: "add", path: "/spec/taints", value: [GPU, OUT_OF_SERVICE] }],
    },
    expect: [{ pointer: "/spec/taints", value: [GPU] }],
  })
  // A Node with none has no value to match.
  expect(outOfServiceChange(node(), true)).toEqual({
    patch: {
      type: "json",
      body: [{ op: "add", path: "/spec/taints", value: [OUT_OF_SERVICE] }],
    },
    expect: [],
  })
  expect(outOfServiceChange(node([GPU, OUT_OF_SERVICE]), false)).toMatchObject({
    patch: { body: [{ op: "add", value: [GPU] }] },
  })
  expect(outOfServiceChange(node([OUT_OF_SERVICE]), false)).toMatchObject({
    patch: { body: [{ op: "remove", path: "/spec/taints" }] },
  })
  expect(isOutOfService(node([GPU]))).toBe(false)
  expect(isOutOfService(node([OUT_OF_SERVICE]))).toBe(true)
})

const server = (minor: string) => ({ gitVersion: "", major: "1", minor })

it("the kubelet is in range only when up to 3 versions older (2 before 1.25) and not newer than the API server", () => {
  for (const [kubelet, minor, outside] of [
    ["v1.33.1", "33+", null],
    ["v1.30.0-eks-1", "33", null],
    ["v1.29.9", "33", true],
    ["v1.34.0", "33", true],
    ["v1.24.0", "26", null],
    ["v1.24.0", "27", true],
    ["v1.25.0", "28", null],
    ["", "33", false],
  ] as const)
    expect([
      kubelet,
      skewText(kubelet, server(minor))?.outside ?? null,
    ]).toEqual([kubelet, outside])
  expect(skewText("v1.33.0", null)).toMatchObject({ outside: false })
})

it("groups Nodes by version, newest first", () => {
  const at = (name: string, kubeletVersion: string) =>
    upgradeNode({
      metadata: { name },
      status: { nodeInfo: { kubeletVersion } },
    })
  expect(
    versionGroups(
      [at("a", "v1.9.0"), at("b", "v1.33.0"), at("c", "v1.9.0")],
      server("33"),
    ).map(({ version, nodes }) => [version, nodes]),
  ).toEqual([
    ["v1.33.0", ["b"]],
    ["v1.9.0", ["a", "c"]],
  ])
})

const NOW = Date.parse("2026-12-23T12:00:00Z")
const going = {
  metadata: {
    name: "db-0",
    namespace: "shop",
    uid: "u1",
    labels: { app: "db" },
    // Started at 11:50 with a grace period of 60 seconds.
    deletionTimestamp: "2026-12-23T11:51:00Z",
    deletionGracePeriodSeconds: 60,
    finalizers: ["example.com/hold"],
  },
  spec: {
    volumes: [{ name: "d", persistentVolumeClaim: { claimName: "data" } }],
  },
  status: { phase: "Running" },
}

it("writes the time since deletion started, the grace period and finalizers for terminating Pods", () => {
  expect(terminatingFacts(going, NOW)).toEqual([
    "Terminating for 10m, with a grace period of 60s",
    "Finalizers left: example.com/hold",
  ])
  expect(terminatingFacts({ metadata: {} }, NOW)).toEqual([])
  const unread = { items: null, error: "forbidden", truncated: false }
  expect(leftFacts(going, unread, NOW)).toHaveLength(2)
})

const all = (...items: unknown[]) => ({ items, error: "", truncated: false })
const UNREAD = { items: null, error: "forbidden", truncated: false }

it("ties left-behind Pods to PersistentVolumeClaims and this Node's VolumeAttachments", () => {
  const volume = (name: string, claim: string) => ({
    metadata: { name },
    spec: { claimRef: { namespace: "shop", name: claim } },
    status: { phase: "Bound" },
  })
  const attachment = (name: string, at: string) => ({
    volume: name,
    node: at,
    attached: true,
    attachError: "",
    detachError: "",
  })
  const running = {
    metadata: { name: "web", namespace: "shop", uid: "u2" },
    spec: {
      volumes: [{ name: "d", persistentVolumeClaim: { claimName: "web" } }],
    },
  }
  const reads = {
    pods: all(going, running),
    volumes: all(volume("pv-1", "data"), volume("pv-2", "web"), {
      metadata: { name: "pv-3" },
    }),
    attachments: [
      attachment("pv-1", "n1"),
      attachment("pv-2", "n1"),
      attachment("pv-3", "n1"),
      attachment("pv-4", "n2"),
    ],
  }
  const lines = stuckLines("n1", reads, NOW)
  expect(lines.map(({ pod, volumes }) => [pod?.name ?? null, volumes])).toEqual(
    [
      [
        "db-0",
        [
          "PersistentVolumeClaim data, PersistentVolume pv-1, attached to this node",
        ],
      ],
      [
        null,
        [
          "PersistentVolume pv-2, PersistentVolumeClaim shop/web, attached to this node",
        ],
      ],
      [null, ["PersistentVolume pv-3, attached to this node"]],
    ],
  )
  expect(lines[1].facts).toEqual(["Used by web, which is not being deleted"])
  expect(lines[2].facts).toEqual(["No pod on this node was found that uses it"])
  // Volumes in use are not counted as remaining cleanup. On a Ready Node they are not even listed.
  expect(lines.map(({ left }) => left)).toEqual([true, false, true])
  expect(stuckLines("n1", reads, NOW, true).map(({ key }) => key)).toEqual([
    "u1",
    "volume/pv-3",
  ])
  // That no Pod uses it is written only when all Pods and PersistentVolumes could be read.
  const cut = (items: unknown[]) => ({ items, error: "", truncated: true })
  const about = (key: string, more: Partial<typeof reads | StuckReads>) => {
    const line = stuckLines(
      "n1",
      { ...reads, ...more } as StuckReads,
      NOW,
    ).find((line) => line.key === `volume/${key}`)
    return [line?.facts[0], line?.left]
  }
  expect([
    about("pv-2", { volumes: UNREAD }),
    about("pv-2", { volumes: cut([volume("pv-1", "data")]) }),
    about("pv-2", { volumes: all() }),
    about("pv-2", { pods: cut([going]) }),
    about("pv-3", { pods: cut([going]) }),
  ]).toEqual(
    [
      "PersistentVolumes could not be read",
      "only some PersistentVolumes were read",
      "no PersistentVolume with that name was found",
      "not all pods on this node were read",
      "not all pods on this node were read",
    ].map((reason) => [
      `Can't tell which pod uses it, because ${reason}`,
      false,
    ]),
  )
  // Pods are shown even when volumes cannot be read.
  expect(
    stuckLines("n1", { ...reads, volumes: UNREAD, attachments: null }, NOW)[0]
      .volumes,
  ).toEqual(["PersistentVolumeClaim data"])
})
