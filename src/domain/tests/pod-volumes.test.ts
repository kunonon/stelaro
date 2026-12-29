import { expect, it } from "vitest"
import {
  attachedElsewhere,
  type ClaimRead,
  type Listed,
  placedClaims,
  podClaimsOf,
  volumeLine,
  volumeNodes,
  volumeTrouble,
} from "@/domain/pod-volumes"
import type { Check } from "@/domain/references"
import { type Attachment, nodePlaceOf } from "@/domain/storage"

type Fields = Record<string, unknown>
const found = (object: unknown): Check => ({ state: "found", object })
const pod = (nodeName?: string, phase = "Pending") => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "web", namespace: "shop" },
  spec: {
    containers: [{ name: "app" }],
    ...(nodeName && { nodeName }),
    volumes: [
      { name: "store", persistentVolumeClaim: { claimName: "data" } },
      { name: "conf", configMap: { name: "conf" } },
    ],
  },
  status: { phase },
})
const read = (spec: Fields = {}, volume: Fields = {}): ClaimRead => ({
  claim: found({
    metadata: { name: "data" },
    spec: { volumeName: "pv1", accessModes: ["ReadWriteOnce"], ...spec },
    status: { phase: "Bound" },
  }),
  volume: found({ spec: { csi: { driver: "d" }, ...volume } }),
})
const attachment = (
  node: string,
  extra: Partial<Attachment> = {},
): Attachment => ({
  volume: "pv1",
  node,
  attached: true,
  attachError: "",
  detachError: "",
  ...extra,
})
const listed = <T>(
  items: T[] | null,
  extra: Partial<Listed<T>> = {},
): Listed<T> => ({ items, error: "", truncated: false, ...extra })
const placed = (data: ClaimRead = read(), of = pod("n1")) =>
  placedClaims(of, { data })[0]
const textOf = (trouble: ReturnType<typeof volumeTrouble>) =>
  trouble?.lines.map((line) => line.map(({ text }) => text).join("")) ?? []

it("extracts only PVC and ephemeral volumes", () => {
  expect(podClaimsOf(pod())).toEqual([{ volume: "store", claim: "data" }])
  expect(
    podClaimsOf({
      metadata: { name: "web" },
      spec: { volumes: [{ name: "tmp", ephemeral: {} }] },
    }),
  ).toEqual([{ volume: "tmp", claim: "web-tmp" }])
})

it("calls it a mismatch only when attached solely to another Node, not counting in-progress attachments or shared access modes", () => {
  const elsewhere = (of: Attachment[], data = read()) =>
    attachedElsewhere(pod("n1"), placed(data), listed(of))
  expect(elsewhere([attachment("n2")])).toEqual(["n2"])
  expect(elsewhere([attachment("n2"), attachment("n1")])).toEqual([])
  expect(elsewhere([attachment("n2", { attached: false })])).toEqual([])
  expect(
    elsewhere([attachment("n2"), attachment("n1", { attached: false })]),
  ).toEqual(["n2"])
  expect(elsewhere([attachment("n2", { volume: "pv9" })])).toEqual([])
  expect(
    elsewhere([attachment("n2")], read({ accessModes: ["ReadWriteMany"] })),
  ).toEqual([])
  // Not compared with Pods whose Node is not decided.
  expect(
    attachedElsewhere(pod(), placed(), listed([attachment("n2")])),
  ).toEqual([])
})

it("the attached Node column distinguishes none from unknown due to unreadable or cut off", () => {
  const attached = (of: Listed<Attachment> | null, data = read()) =>
    volumeLine(placed(data), of).attached
  expect(attached(listed([attachment("n2")]))).toBe("n2")
  expect(attached(listed([attachment("n1", { attached: false })]))).toBe(
    "Attaching to n1",
  )
  expect(
    attached(listed([attachment("n1", { attached: false }), attachment("n2")])),
  ).toBe("n2, attaching to n1")
  expect(attached(listed<Attachment>([]))).toBe("No attachment found")
  expect(attached(listed<Attachment>([], { truncated: true }))).toBe(
    "Can't tell",
  )
  expect(attached(listed<Attachment>(null, { error: "forbidden" }))).toBe(
    "Can't tell",
  )
  expect(attached(listed<Attachment>(null))).toBe("Reading…")
  expect(attached(null, read({}, { local: { path: "/x" } }))).toBe(
    "Not needed (on the node)",
  )
  expect(attached(null, read({}, { nfs: { server: "s" } }))).toBe(
    "Not needed (NFS)",
  )
  expect(attached(null, read({ volumeName: "" }))).toBe("—")
})

it("distinguishes a missing PVC from an unreadable one, and shows the PVC state even if only the PV is unreadable", () => {
  const line = (data: ClaimRead) => volumeLine(placed(data), null)
  expect(line({ claim: { state: "missing" }, volume: null })).toMatchObject({
    status: "Not found",
    tone: "failing",
    missing: true,
  })
  expect(
    line({ claim: { state: "unknown", reason: "forbidden" }, volume: null }),
  ).toMatchObject({ status: "Could not read: forbidden", tone: null })
  expect(
    line({
      ...read(),
      volume: { state: "unknown", reason: "forbidden" },
    }),
  ).toMatchObject({
    status: "Bound",
    tone: null,
    volumeName: "pv1",
    volumeNote: "Could not read: forbidden",
  })
})

it("for a mismatch, shows that Node's Ready, other Pods using the same PVC and a caveat that avoids certainty", () => {
  const notReady = found({
    metadata: { name: "n2" },
    status: { conditions: [{ type: "Ready", status: "False" }] },
  })
  const holder = {
    ...pod("n2", "Running"),
    metadata: { name: "old", deletionTimestamp: "2026-12-01T00:00:00Z" },
  }
  const trouble = (pods: Listed<unknown>, nodes: Record<string, Check>) =>
    textOf(
      volumeTrouble(pod("n1"), placed(), listed([attachment("n2")]), {
        nodes,
        pods,
      }),
    )
  expect(
    trouble(listed<unknown>([pod("n1"), holder]), { n2: notReady }),
  ).toEqual([
    "pv1 is attached to n2, but this Pod is on n1.",
    "n2 is not Ready.",
    "Other Pods that use data: old (terminating) on n2",
    "An attachment alone does not show that anything is still writing to the volume.",
  ])
  expect(
    trouble(listed<unknown>(null, { error: "forbidden" }), {
      n2: { state: "unknown", reason: "forbidden" },
    }).slice(1, 3),
  ).toEqual([
    "Could not read node n2: forbidden",
    "Could not read the Pods that use data: forbidden",
  ])
  expect(
    trouble(listed<unknown>([]), { n2: { state: "missing" } }).slice(1, 3),
  ).toEqual([
    "Node n2 no longer exists.",
    "No other Pod in this namespace uses data.",
  ])
})

it("shows attach and detach failure messages even without a mismatch", () => {
  const trouble = (of: Attachment) =>
    textOf(
      volumeTrouble(pod("n1"), placed(), listed([of]), {
        nodes: {},
        pods: null,
      }),
    )
  expect(
    trouble(attachment("n1", { attached: false, attachError: "timed out" })),
  ).toEqual(["Could not attach pv1 to n1: timed out"])
  expect(trouble(attachment("n1", { detachError: "busy" }))).toEqual([
    "Could not detach pv1 from n1: busy",
  ])
  expect(trouble(attachment("n1"))).toEqual([])
})

const zone = (...values: string[]) => ({
  nodeAffinity: {
    required: {
      nodeSelectorTerms: [
        { matchExpressions: [{ key: "zone", operator: "In", values }] },
      ],
    },
  },
})
const node = (name: string, zone: string) =>
  nodePlaceOf({ metadata: { name, labels: { zone } } })

it("orders matching Nodes by number of matching PVCs, showing none without conditions", () => {
  const claims = placedClaims(
    {
      metadata: { name: "web" },
      spec: {
        volumes: ["a", "b"].map((name) => ({
          name,
          persistentVolumeClaim: { claimName: name },
        })),
      },
    },
    { a: read({}, zone("x", "y")), b: read({}, zone("y")) },
  )
  const result = volumeNodes(claims, [
    node("n1", "x"),
    node("n2", "y"),
    node("n3", "z"),
  ])
  expect(result?.conditions).toEqual([
    { claim: "a", text: "zone in (x, y)" },
    { claim: "b", text: "zone=y" },
  ])
  expect(result?.rows?.map(({ name, fits }) => [name, fits])).toEqual([
    ["n2", ["a", "b"]],
    ["n1", ["a"]],
  ])
  expect(volumeNodes(claims, null)?.rows).toBeNull()
  expect(volumeNodes([placed()], [node("n1", "x")])).toBeNull()
})

it("uses the same status mark as PVC Storage", () => {
  const tone = (status: Fields, metadata: Fields = {}) =>
    volumeLine(
      placed({ claim: found({ metadata, status }), volume: null }),
      null,
    ).tone
  expect(tone({ phase: "Bound" })).toBeNull()
  expect(tone({ phase: "Pending" })).toBe("progressing")
  expect(tone({ phase: "Bound" }, { deletionTimestamp: "t" })).toBe(
    "progressing",
  )
  expect(tone({ phase: "Lost" })).toBe("failing")
})

it("for finished Pods, does not treat attachment to another Node, attach failures or missing targets as problems", () => {
  const facts = { nodes: {}, pods: null }
  const attachments = listed([attachment("n2", { detachError: "busy" })])
  for (const phase of ["Succeeded", "Failed"])
    expect(
      volumeTrouble(pod("n1", phase), placed(), attachments, facts),
    ).toBeNull()
  expect(
    volumeTrouble(pod("n1", "Running"), placed(), attachments, facts),
  ).not.toBeNull()
  const gone: ClaimRead = { claim: { state: "missing" }, volume: null }
  expect(volumeLine(placed(gone), null, true)).toMatchObject({
    status: "Not found",
    tone: null,
    missing: false,
  })
})

it("merges Node conditions into one for a Pod using the same PVC in two volumes", () => {
  const claims = placedClaims(
    {
      metadata: { name: "web" },
      spec: {
        volumes: ["a", "b"].map((name) => ({
          name,
          persistentVolumeClaim: { claimName: "data" },
        })),
      },
    },
    { data: read({}, zone("x")) },
  )
  expect(claims).toHaveLength(2)
  expect(volumeNodes(claims, [node("n1", "x")])).toMatchObject({
    conditions: [{ claim: "data" }],
    rows: [{ fits: ["data"] }],
  })
})
