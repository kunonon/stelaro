import { expect, it } from "vitest"
import { claimUsers, unusedSince } from "@/domain/claim-users"
import { classifyData, userIndex } from "@/domain/reference-index"
import { type UserLists, usersOf } from "@/domain/reference-users"

const GROUPS: Record<string, string> = {
  Pod: "v1",
  ServiceAccount: "v1",
  Ingress: "networking.k8s.io/v1",
  Job: "batch/v1",
  CronJob: "batch/v1",
  Rollout: "argoproj.io/v1alpha1",
}
const object = (
  kind: string,
  name: string,
  owner: [string, string] | null,
  rest: Record<string, unknown>,
) => ({
  apiVersion: GROUPS[kind] ?? "apps/v1",
  kind,
  metadata: {
    name,
    uid: `u-${kind}-${name}`,
    ...(owner && {
      ownerReferences: [
        {
          apiVersion: GROUPS[owner[0]] ?? "apps/v1",
          kind: owner[0],
          name: owner[1],
          uid: `u-${owner[0]}-${owner[1]}`,
          controller: true,
        },
      ],
    }),
  },
  ...rest,
})
const reads = (kind: "configMap" | "secret", ...names: string[]) => ({
  containers: [
    {
      name: "app",
      envFrom: names.map((name) => ({ [`${kind}Ref`]: { name } })),
    },
  ],
})
const mounts = (claimName: string) => ({
  containers: [{ name: "app" }],
  volumes: [{ name: "data", persistentVolumeClaim: { claimName } }],
})
const template = (spec: object, extra: object = {}) => ({
  spec: { ...extra, template: { spec } },
})
const listsOf = (lists: Partial<UserLists>): UserLists => ({
  pods: [],
  workloads: [],
  serviceAccounts: [],
  ingresses: [],
  ...lists,
})

it("looking up by name gives the same users as usersOf", () => {
  const lists = listsOf({
    workloads: [
      object("Deployment", "web", null, template(reads("secret", "now"))),
      object(
        "ReplicaSet",
        "web-1",
        ["Deployment", "web"],
        template(reads("secret", "old")),
      ),
      object("Rollout", "none", null, {}),
      object(
        "ReplicaSet",
        "canary",
        ["Rollout", "canary"],
        template(reads("secret", "roll")),
      ),
      object("CronJob", "nightly", null, {
        spec: { jobTemplate: template(reads("secret", "now")) },
      }),
      object("Job", "nightly-1", ["CronJob", "nightly"], {
        ...template(reads("secret", "now")),
        status: { conditions: [{ type: "Complete", status: "True" }] },
      }),
    ],
    pods: [
      object("Pod", "web-1-a", ["ReplicaSet", "web-1"], {
        spec: reads("secret", "old", "injected"),
      }),
      object("Pod", "alone", null, { spec: reads("secret", "now") }),
    ],
    serviceAccounts: [
      object("ServiceAccount", "default", null, {
        imagePullSecrets: [{ name: "pull" }],
      }),
    ],
    ingresses: [
      object("Ingress", "shop", null, {
        spec: { tls: [{ secretName: "tls" }] },
      }),
    ],
  })
  const index = userIndex("Secret", lists)
  for (const name of ["now", "old", "roll", "injected", "pull", "tls", "none"])
    expect(index(name).users).toEqual(usersOf({ kind: "Secret", name }, lists))
  expect(index("now").users).toHaveLength(3)
  expect(index("none").users).toEqual([])

  const claims = listsOf({
    workloads: [
      object("StatefulSet", "db", null, {
        spec: {
          replicas: 1,
          volumeClaimTemplates: [{ metadata: { name: "data" } }],
          template: { spec: { containers: [{ name: "app" }] } },
        },
      }),
    ],
    pods: [
      object("Pod", "db-0", ["StatefulSet", "db"], {
        spec: mounts("data-db-0"),
      }),
    ],
  })
  const claim = userIndex("PersistentVolumeClaim", claims)
  for (const name of ["data-db-0", "data-db-1", "other"])
    expect(claim(name).users).toEqual(
      usersOf({ kind: "PersistentVolumeClaim", name }, claims),
    )
})

it("splits ConfigMaps into current references, old revisions only, system-managed and unreferenced", () => {
  const items = (...names: string[]) =>
    names.map((name) => ({
      name,
      type: "",
      object:
        name === "owned"
          ? object("ConfigMap", name, ["Issuer", "ca"], {})
          : object("ConfigMap", name, null, {}),
    }))
  const found = classifyData(
    "ConfigMap",
    items(
      "now",
      "old-set",
      "old-daemon",
      "rollout",
      "finished",
      "owned",
      "kube-root-ca.crt",
      "free",
    ),
    listsOf({
      workloads: [
        object("DaemonSet", "agent", null, template(reads("configMap"))),
        object("Deployment", "web", null, template(reads("configMap", "now"))),
        object(
          "ReplicaSet",
          "web-1",
          ["Deployment", "web"],
          template(reads("configMap", "old-set"), { replicas: 0 }),
        ),
        // A ReplicaSet of a kind that has not been read. Even at 0 replicas, it cannot be called an
        // old revision.
        object(
          "ReplicaSet",
          "canary-1",
          ["Rollout", "canary"],
          template(reads("configMap", "rollout"), { replicas: 0 }),
        ),
        object("Job", "once", null, {
          ...template(reads("configMap", "finished")),
          status: { conditions: [{ type: "Failed", status: "True" }] },
        }),
      ],
    }),
    [
      object("ControllerRevision", "agent-5d", ["DaemonSet", "agent"], {
        data: {
          spec: { template: { spec: reads("configMap", "old-daemon", "now") } },
        },
      }),
    ],
  )
  expect(found).toEqual([
    { name: "now", use: "used", notes: ["Deployment/web"] },
    { name: "old-set", use: "revisions", notes: ["Deployment/web"] },
    { name: "old-daemon", use: "revisions", notes: ["DaemonSet/agent"] },
    { name: "rollout", use: "used", notes: ["Rollout/canary"] },
    { name: "finished", use: "none", notes: ["Finished: Job/once"] },
    { name: "owned", use: "managed", notes: ["Owned by Issuer/ca"] },
    {
      name: "kube-root-ca.crt",
      use: "managed",
      notes: ["Published by the cluster"],
    },
    { name: "free", use: "none", notes: [] },
  ])
})

it("splits Helm releases and tokens by Secret type", () => {
  const item = (name: string, type: string) => ({ name, type, object: {} })
  const found = classifyData(
    "Secret",
    [
      item("sh.helm.release.v1.web.v1", "helm.sh/release.v1"),
      item("robot", "kubernetes.io/service-account-token"),
      item("free", "Opaque"),
    ],
    listsOf({}),
    [],
  )
  expect(found.map(({ use, notes }) => [use, ...notes])).toEqual([
    ["managed", "Helm release"],
    ["managed", "ServiceAccount token"],
    ["none"],
  ])
})

it("looks up, per namespace, Pods using a PVC and workloads referencing it without Pods", () => {
  const row = (namespace: string, object: unknown) => ({ namespace, object })
  const done = object("Pod", "done", null, {
    spec: mounts("shared"),
    status: { phase: "Succeeded" },
  })
  const leaving = object("Pod", "leaving", null, { spec: mounts("shared") })
  const usersIn = claimUsers(
    [
      row("shop", done),
      row("shop", {
        ...leaving,
        metadata: { ...leaving.metadata, deletionTimestamp: "2026-01-01" },
      }),
      row(
        "shop",
        object("Pod", "db-0", ["StatefulSet", "db"], {
          spec: mounts("data-db-0"),
        }),
      ),
      row("other", object("Pod", "far", null, { spec: mounts("idle") })),
    ],
    [
      row(
        "shop",
        object("StatefulSet", "db", null, {
          spec: {
            replicas: 1,
            volumeClaimTemplates: [{ metadata: { name: "data" } }],
            template: { spec: { containers: [{ name: "app" }] } },
          },
        }),
      ),
      row(
        "shop",
        object(
          "Deployment",
          "web",
          null,
          template(mounts("idle"), { replicas: 0 }),
        ),
      ),
      row(
        "shop",
        object(
          "Deployment",
          "busy",
          null,
          template(mounts("shared"), { replicas: 2 }),
        ),
      ),
      row(
        "shop",
        object("CronJob", "backup", null, {
          spec: { jobTemplate: template(mounts("idle")) },
        }),
      ),
      // A DaemonSet with no matching Node, and a suspended Job. A Job that has already run is no
      // longer used.
      ...[0, 1].map((desiredNumberScheduled) =>
        row(
          "shop",
          object("DaemonSet", `agent-${desiredNumberScheduled}`, null, {
            ...template(mounts("quiet")),
            status: { desiredNumberScheduled },
          }),
        ),
      ),
      ...[true, false].map((suspend) =>
        row(
          "shop",
          object(
            "Job",
            `load-${suspend}`,
            null,
            template(mounts("quiet"), { suspend }),
          ),
        ),
      ),
    ],
  )
  expect(usersIn("shop", "quiet")).toEqual({
    pods: [],
    workloads: ["DaemonSet agent-0 (0 pods)", "Job load-true (suspended)"],
  })
  expect(usersIn("shop", "shared")).toEqual({
    pods: ["leaving (terminating)"],
    workloads: [],
  })
  expect(usersIn("shop", "data-db-0")).toEqual({
    pods: ["db-0"],
    workloads: [],
  })
  expect(usersIn("shop", "data-db-3")).toEqual({
    pods: [],
    workloads: ["StatefulSet db, replica 3"],
  })
  expect(usersIn("shop", "idle")).toEqual({
    pods: [],
    workloads: ["CronJob backup", "Deployment web (0 replicas)"],
  })
  expect(usersIn("other", "idle").pods).toEqual(["far"])
  expect(usersIn("empty", "idle")).toEqual({ pods: [], workloads: [] })
})

it("returns the unused duration only when the Unused condition is True", () => {
  const claim = (status: string) => ({
    status: {
      conditions: [
        { type: "Unused", status, lastTransitionTime: "2026-01-02T00:00:00Z" },
      ],
    },
  })
  expect(unusedSince(claim("True"))).toBe(Date.UTC(2026, 0, 2))
  expect(unusedSince(claim("False"))).toBeNull()
  expect(unusedSince({})).toBeNull()
})

it("does not mark as old-revisions-only if the revision owner's template was not read", () => {
  const revision = object("ControllerRevision", "db-1", ["StatefulSet", "db"], {
    data: { spec: { template: { spec: reads("configMap", "live") } } },
  })
  const classify = (workloads: unknown[]) =>
    classifyData(
      "ConfigMap",
      [{ name: "live", type: "", object: {} }],
      listsOf({ workloads }),
      [revision],
    )
  expect(classify([])).toEqual([
    {
      name: "live",
      use: "used",
      notes: ["StatefulSet/db (its current template was not read)"],
    },
  ])
  const set = object("StatefulSet", "db", null, template(reads("configMap")))
  expect(classify([set])).toEqual([
    { name: "live", use: "revisions", notes: ["StatefulSet/db"] },
  ])
})
