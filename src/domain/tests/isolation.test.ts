import { describe, expect, it } from "vitest"
import {
  type IsolationReads,
  isolationChange,
  isolationEffects,
  isolationNotes,
  isolationOwner,
  isolationPlans,
} from "@/domain/isolation"
import type { Controller } from "@/domain/owners"

const listed = (items: unknown[] | null, error = "") => ({
  items,
  error,
  truncated: false,
})
const NONE: IsolationReads = {
  services: listed([]),
  budgets: listed([]),
  policies: listed([]),
  pods: listed([]),
}
const LABELS = { app: "web", "pod-template-hash": "7d9f", role: "front" }
const service = (name: string, selector: object) => ({
  metadata: { name },
  spec: { selector },
})
const policy = (name: string, podSelector: object, policyTypes: string[]) => ({
  metadata: { name },
  spec: { podSelector, policyTypes },
})
const known = (selector: Record<string, unknown>) => ({
  state: "known" as const,
  name: "ReplicaSet web-7d9f",
  selector,
})
const SET = known({ matchLabels: { app: "web", "pod-template-hash": "7d9f" } })

describe("labels to remove", () => {
  it("can remove from the Service while keeping management when there is a label only the Service uses", () => {
    const reads = {
      ...NONE,
      services: listed([service("web", { app: "web", role: "front" })]),
    }
    expect(isolationPlans(LABELS, SET, reads)).toEqual({
      traffic: { remove: ["role"] },
      owner: { remove: ["app"] },
    })
  })

  it("gives the reason they cannot be separated when every Service label is included in the owner selector", () => {
    const reads = {
      ...NONE,
      services: listed([service("web", { app: "web" })]),
    }
    expect(isolationPlans(LABELS, SET, reads)).toEqual({
      traffic: {
        blocked:
          "Service web selects only by app, which ReplicaSet web-7d9f also uses.",
      },
      owner: { remove: ["app"] },
    })
  })

  it("also handles owners with matchExpressions", () => {
    const owner = known({
      matchExpressions: [
        { key: "pod-template-hash", operator: "Exists" },
        { key: "canary", operator: "DoesNotExist" },
      ],
    })
    const reads = {
      ...NONE,
      services: listed([service("web", { app: "web" })]),
    }
    expect(isolationPlans(LABELS, owner, reads)).toEqual({
      traffic: { remove: ["app"] },
      owner: { remove: ["app", "pod-template-hash"] },
    })
  })

  it("can remove only from management without a Service, and only from the Service without an owner", () => {
    expect(isolationPlans(LABELS, SET, NONE)).toEqual({
      traffic: { blocked: "No Service selects this pod." },
      owner: { remove: ["app"] },
    })
    const reads = {
      ...NONE,
      services: listed([service("web", { app: "web" })]),
    }
    expect(isolationPlans(LABELS, { state: "none" }, reads)).toEqual({
      traffic: { remove: ["app"] },
      owner: { blocked: "No controller manages this pod." },
    })
  })

  it("chooses the one that newly matches fewer targets and leaves fewer NetworkPolicies", () => {
    const reads = {
      ...NONE,
      services: listed([service("web", { app: "web", role: "front" })]),
      // A policy that selects a Pod without app, and a policy that selects by role.
      policies: listed([
        policy(
          "no-app",
          { matchExpressions: [{ key: "app", operator: "DoesNotExist" }] },
          ["Ingress"],
        ),
      ]),
    }
    expect(isolationPlans(LABELS, SET, reads).owner).toEqual({
      remove: ["role", "pod-template-hash"],
    })
    expect(
      isolationPlans(LABELS, SET, {
        ...NONE,
        policies: listed([
          policy("web", { matchLabels: { app: "web" } }, ["Ingress"]),
        ]),
      }).owner,
    ).toEqual({ remove: ["pod-template-hash"] })
  })

  it("can choose neither when the Service or the owner cannot be read", () => {
    for (const { traffic, owner } of [
      isolationPlans(LABELS, SET, {
        ...NONE,
        services: listed(null, "forbidden"),
      }),
      isolationPlans(
        LABELS,
        { state: "unknown", name: "ReplicaSet web", reason: "forbidden" },
        { ...NONE, services: listed([service("web", { app: "web" })]) },
      ),
    ])
      for (const plan of [traffic, owner])
        expect(plan).toEqual({
          blocked: expect.stringMatching(/^Could not .*: forbidden\.$/),
        })
  })
})

describe("how owners are read", () => {
  const owner = (group: string, kind: string): Controller => ({
    group,
    kind,
    name: "web",
    uid: "o",
  })
  const read = (uid: string, selector: object) => ({
    state: "found" as const,
    object: { metadata: { uid }, spec: { selector } },
  })
  it("uses only kinds whose selection is known, and does not treat a recreated owner as the owner", () => {
    expect(
      isolationOwner(
        owner("", "ReplicationController"),
        read("o", { app: "web" }),
      ),
    ).toMatchObject({ selector: { matchLabels: { app: "web" } } })
    expect(
      isolationOwner(owner("apps", "ReplicaSet"), read("other", {})),
    ).toEqual({ state: "none" })
    expect(
      isolationOwner(owner("kubeflow.org", "PyTorchJob"), {
        state: "checking",
      }),
    ).toEqual({ state: "opaque", name: "PyTorchJob web" })
    // An owner that has not been read is not treated as nonexistent.
    expect(
      isolationOwner(owner("apps", "ReplicaSet"), { state: "unchecked" }),
    ).toMatchObject({ state: "unknown", name: "ReplicaSet web" })
  })
})

describe("after removal", () => {
  const pod = { metadata: { uid: "u1", labels: LABELS }, spec: {} }
  const app = { matchLabels: { app: "web" } }
  const warnings = (reads: Partial<IsolationReads>) =>
    isolationEffects(pod, ["app"], { ...NONE, ...reads })
      .filter(({ tone }) => tone === "warning")
      .map(({ text }) => text)

  it("warns that restrictions go away when no NetworkPolicy remains", () => {
    expect(
      warnings({
        policies: listed([policy("web", app, ["Ingress", "Egress"])]),
      }),
    ).toEqual([
      "No NetworkPolicy restricts the ingress and egress traffic of this pod after that",
    ])
    // Only the receiving side remains.
    expect(
      warnings({
        policies: listed([
          policy("web", app, ["Ingress", "Egress"]),
          policy("all", {}, ["Ingress"]),
        ]),
      }),
    ).toContain(
      "No NetworkPolicy restricts the egress traffic of this pod after that",
    )
    expect(warnings({})).toEqual([])
  })

  it("warns that restrictions may go away when NetworkPolicies cannot be read", () => {
    expect(warnings({ policies: listed(null, "forbidden") })).toEqual([
      "The restrictions on the traffic of this pod may be lifted. Could not read NetworkPolicies: forbidden",
    ])
  })

  it("lists the Services it leaves, and writes that this takes effect at the time of this operation, not on save", () => {
    const [effect] = isolationEffects(pod, ["app"], {
      ...NONE,
      services: listed([service("web", { app: "web" })]),
    })
    expect(effect.text).toBe("Service web stops selecting this pod")
    expect(effect.details[0]).toBe(
      "Takes effect as soon as the labels are removed.",
    )
  })

  it("writes for a StatefulSet that a replacement with the same name cannot be created until it is deleted", () => {
    const set = { group: "apps", kind: "StatefulSet", name: "db", uid: "o" }
    expect(isolationNotes("owner", set, "db-0")[0]).toBe(
      "StatefulSet db can't create another db-0 until this pod is deleted.",
    )
    expect(
      isolationNotes("owner", { ...set, kind: "ReplicaSet" }, "db-0")[0],
    ).toContain("may start another pod")
    expect(isolationNotes("owner", set, "db-0").join(" ")).toContain(
      "can take this pod over. That was not checked.",
    )
    expect(isolationNotes("traffic", set, "db-0").join(" ")).not.toContain(
      "take this pod over",
    )
  })

  it("removes the key after matching the shown value", () => {
    expect(isolationChange({ "a/b~c": "1" }, ["a/b~c"])).toEqual({
      patch: {
        type: "json",
        body: [{ op: "remove", path: "/metadata/labels/a~1b~0c" }],
      },
      expect: [{ pointer: "/metadata/labels/a~1b~0c", value: "1" }],
    })
  })
})
