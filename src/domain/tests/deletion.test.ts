import { describe, expect, it } from "vitest"
import {
  deletionBlocker,
  deletionNotes,
  deletionOf,
  needsTypedName,
  terminatingText,
} from "@/domain/deletion"
import type { Check } from "@/domain/references"
import {
  APPLICATION_KIND,
  APPLICATION_SET_KIND,
  ARGO_CD_KINDS,
  kindsFromDiscovery,
  NAMESPACE_KIND,
  PERSISTENT_VOLUME_CLAIM_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
} from "@/domain/resource"

const kindOf = (group: string, kind: string): ResourceKind => ({
  group,
  version: "v1",
  plural: `${kind.toLowerCase()}s`,
  kind,
  namespaced: true,
  label: kind,
})
const CRD = kindOf("apiextensions.k8s.io", "CustomResourceDefinition")
const notes = (
  kind: ResourceKind,
  object: object,
  { volume = { state: "unchecked" } as Check, managers = [] as string[] } = {},
) => deletionNotes(kind, object, { volume, managers })

it("passes background as propagation so owned objects are deleted too, and adds the bulk marker", () => {
  expect(deletionOf()).toEqual({ propagation: "background", purpose: "delete" })
  const batch = { id: "b", label: "Delete 2 Pods" }
  expect(deletionOf(batch)).toEqual({
    propagation: "background",
    purpose: "delete",
    batch,
  })
})

it("asks to type the name only for Namespace, CRD and PersistentVolumeClaim", () => {
  const typed = [...RESOURCE_KINDS, CRD].filter(needsTypedName)
  expect(typed.map(({ kind }) => kind).sort()).toEqual([
    "CustomResourceDefinition",
    "Namespace",
    "PersistentVolumeClaim",
  ])
})

describe("kinds that cannot be deleted", () => {
  it("gives a reason for the three Argo CD kinds, and allows deleting a Rollout of the same group", () => {
    expect(ARGO_CD_KINDS).toHaveLength(3)
    for (const kind of [APPLICATION_KIND, APPLICATION_SET_KIND])
      expect(deletionBlocker(kind)).toContain("Argo CD resources can't be")
    expect(deletionBlocker(kindOf("argoproj.io", "Rollout"))).toBeNull()
  })

  it("refuses only kinds whose API is known not to accept delete, not kinds where that is unknown", () => {
    const found = (kind: string, group: string, deletable?: boolean) => ({
      group,
      version: "v1",
      plural: kind.toLowerCase(),
      kind,
      namespaced: true,
      shortNames: [],
      deletable,
    })
    const [fixed, status, widget, unknown] = kindsFromDiscovery(
      [
        found("Pod", "", false),
        found("ComponentStatus", "", false),
        found("Widget", "example.com", true),
        found("Old", "example.com"),
      ],
      RESOURCE_KINDS,
    )
    for (const kind of [fixed, status])
      expect(deletionBlocker(kind)).toBe(
        `The API does not support deleting ${kind.kind} resources.`,
      )
    expect(deletionBlocker(widget)).toBeNull()
    expect(deletionBlocker(unknown)).toBeNull()
    // Built-in kinds are considered deletable even before discovery is read.
    expect(RESOURCE_KINDS.every(({ deletable }) => deletable !== false)).toBe(
      true,
    )
  })
})

describe("lines below the question", () => {
  it("decides what happens to PersistentVolumeClaim data from the PersistentVolume settings, and does not decide when they are unreadable", () => {
    const claim = { spec: { volumeName: "pv-1" } }
    const of = (volume: Check) =>
      notes(PERSISTENT_VOLUME_CLAIM_KIND, claim, { volume })[0]
    const policy = (persistentVolumeReclaimPolicy: string): Check => ({
      state: "found",
      object: { spec: { persistentVolumeReclaimPolicy } },
    })
    expect(of(policy("Delete"))).toContain("also deletes the PersistentVolume")
    expect(of(policy("Retain"))).toContain("are kept")
    expect(of(policy("Recycle"))).toContain("Could not check")
    expect(of({ state: "unknown", reason: "forbidden" })).toBe(
      "Could not check whether the data is deleted: forbidden",
    )
    expect(of({ state: "checking" })).toContain("Checking")
    expect(notes(PERSISTENT_VOLUME_CLAIM_KIND, { spec: {} })).toEqual([
      "No PersistentVolume is bound to this claim.",
    ])
  })

  it("states first that a Namespace and a CRD are deleted along with their contents", () => {
    expect(notes(NAMESPACE_KIND, {})[0]).toContain("Everything in this")
    expect(notes(CRD, { spec: { names: { kind: "Widget" } } })).toEqual([
      "Every Widget in the cluster is deleted with it.",
    ])
  })

  it("states for a StatefulSet, from its settings, whether the PersistentVolumeClaims remain", () => {
    const set = kindOf("apps", "StatefulSet")
    const spec = { volumeClaimTemplates: [{ metadata: { name: "data" } }] }
    expect(notes(set, { spec })).toEqual([
      "Its pods are deleted too. Its PersistentVolumeClaims are kept.",
    ])
    expect(
      notes(set, {
        spec: {
          ...spec,
          persistentVolumeClaimRetentionPolicy: { whenDeleted: "Delete" },
        },
      })[0],
    ).toContain("PersistentVolumeClaims are deleted too")
  })

  it("writes owners and finalizers only when present, in at most 3 lines", () => {
    expect(notes(kindOf("", "ConfigMap"), {})).toEqual([])
    const metadata = {
      finalizers: ["example.com/keep"],
      ownerReferences: [
        {
          apiVersion: "apps/v1",
          kind: "Deployment",
          name: "web",
          controller: true,
        },
      ],
    }
    expect(notes(kindOf("apps", "ReplicaSet"), { metadata })).toEqual([
      "Its pods are deleted too.",
      "Controlled by Deployment web. It may be created again.",
      "It stays until its finalizers finish: example.com/keep.",
    ])
    // If the managed targets were fully read, do not duplicate the owner line.
    const lines = notes(
      kindOf("apps", "ReplicaSet"),
      { metadata },
      { managers: ["Managed by Deployment web", "Managed by Argo CD"] },
    )
    expect(lines).toHaveLength(3)
    expect(lines.join(" ")).not.toContain("Controlled by")
  })
})

it("shows the finalizers being waited on while it remains, including the spec finalizers for a Namespace", () => {
  const deletionTimestamp = "2026-12-23T00:00:00Z"
  const metadata = { deletionTimestamp, finalizers: ["a/b"] }
  expect(terminatingText(kindOf("", "ConfigMap"), { metadata })).toBe(
    "Terminating. Waiting for finalizers: a/b",
  )
  expect(
    terminatingText(NAMESPACE_KIND, {
      metadata: { deletionTimestamp },
      spec: { finalizers: ["kubernetes"] },
    }),
  ).toBe("Terminating. Waiting for finalizers: kubernetes")
  expect(
    terminatingText(kindOf("", "ConfigMap"), {
      metadata: { deletionTimestamp },
    }),
  ).toBe("Terminating")
})
