import { expect, it } from "vitest"
import {
  checkedNote,
  noUsersNote,
  type UsedTarget,
  type UserLists,
  uncheckedNotes,
  usersOf,
} from "@/domain/reference-users"
import { whereText } from "@/domain/references"

const GROUPS: Record<string, string> = {
  Pod: "v1",
  ReplicationController: "v1",
  ServiceAccount: "v1",
  Ingress: "networking.k8s.io/v1",
  Job: "batch/v1",
  CronJob: "batch/v1",
}
function object(
  kind: string,
  name: string,
  {
    owner,
    ...rest
  }: { owner?: [string, string, string?] } & Record<string, unknown> = {},
) {
  return {
    apiVersion: GROUPS[kind] ?? "apps/v1",
    kind,
    metadata: {
      name,
      uid: `u-${kind}-${name}`,
      ...(owner && {
        ownerReferences: [
          {
            apiVersion: owner[2] ?? GROUPS[owner[0]] ?? "apps/v1",
            kind: owner[0],
            name: owner[1],
            uid: `u-${owner[0]}-${owner[1]}`,
            controller: true,
          },
        ],
      }),
    },
    ...rest,
  }
}
const env = (name: string, key = "a") => ({
  containers: [
    {
      name: "app",
      env: [{ name: "A", valueFrom: { configMapKeyRef: { name, key } } }],
    },
  ],
})
const plain = { containers: [{ name: "app" }] }
const template = (spec: object, extra: object = {}) => ({
  spec: { ...extra, template: { spec } },
})
const filled = (spec: object) => ({ serviceAccountName: "default", ...spec })

const users = (target: UsedTarget, lists: Partial<UserLists>) =>
  usersOf(target, {
    pods: [],
    workloads: [],
    serviceAccounts: [],
    ingresses: [],
    ...lists,
  }).map(({ owner, uses, note, effect, pods, read }) =>
    [
      `${owner.kind}/${owner.name}${read ? "" : ` (${pods.length} pods)`}`,
      whereText(uses),
      note,
      effect,
    ].filter(Boolean),
  )
const CONF: UsedTarget = { kind: "ConfigMap", name: "conf" }

it("groups Pods and ReplicaSets into the Deployment row and separates references absent from the current template", () => {
  const lists = (current: object, pod: object, old: object = plain) => ({
    workloads: [
      object("Deployment", "web", template(current)),
      object("ReplicaSet", "web-1", {
        owner: ["Deployment", "web"],
        ...template(old),
      }),
    ],
    pods: [
      object("Pod", "web-1-a", {
        owner: ["ReplicaSet", "web-1"],
        spec: filled(pod),
      }),
    ],
  })
  expect(users(CONF, lists(env("conf"), env("conf")))).toEqual([
    ["Deployment/web", "env A", "After Pod restart"],
  ])
  expect(users(CONF, lists(plain, env("conf")))).toEqual([
    [
      "Deployment/web",
      "env A",
      "in Pods, not in the current template",
      "After Pod restart",
    ],
  ])
  expect(users(CONF, lists(plain, plain, env("conf")))).toEqual([
    ["Deployment/web", "env A", "earlier revisions only", "After Pod restart"],
  ])
  expect(users(CONF, lists(plain, plain))).toEqual([])
})

it("treats an unspecified ServiceAccount as default, without saying only Pods use it", () => {
  expect(
    users(
      { kind: "ServiceAccount", name: "default" },
      {
        workloads: [object("StatefulSet", "db", template(plain))],
        pods: [
          object("Pod", "db-0", {
            owner: ["StatefulSet", "db"],
            spec: filled(plain),
          }),
        ],
      },
    ),
  ).toEqual([["StatefulSet/db", "default (not set)"]])
})

it("counts pull Secrets copied from the ServiceAccount as users, and searches Ingress TLS", () => {
  const target: UsedTarget = { kind: "Secret", name: "reg" }
  const lists = {
    workloads: [object("DaemonSet", "agent", template(plain))],
    pods: [
      object("Pod", "agent-x", {
        owner: ["DaemonSet", "agent"],
        spec: filled({ ...plain, imagePullSecrets: [{ name: "reg" }] }),
      }),
    ],
    ingresses: [
      object("Ingress", "front", {
        spec: { tls: [{ secretName: "reg", hosts: ["a.example.com"] }] },
      }),
      object("Ingress", "other", { spec: { tls: [{ secretName: "x" }] } }),
    ],
  }
  const account = {
    ...object("ServiceAccount", "default"),
    imagePullSecrets: [{ name: "reg" }],
  }
  expect(users(target, { ...lists, serviceAccounts: [account] })).toEqual([
    [
      "DaemonSet/agent",
      "imagePullSecrets (via ServiceAccount/default)",
      "On the next image pull",
    ],
    [
      "Ingress/front",
      "tls (a.example.com)",
      "Depends on the ingress controller",
    ],
    ["ServiceAccount/default", "imagePullSecrets", "On the next image pull"],
  ])
  // If ServiceAccounts cannot be read, do not decide where it came from.
  expect(users(target, { ...lists, serviceAccounts: null })[0]).toEqual([
    "DaemonSet/agent",
    "imagePullSecrets",
    "On the next image pull",
  ])
})

it("finds StatefulSet PVCs by the ordinal rule even at 0 replicas, and marks those beyond the current count", () => {
  const set = (name: string, spec: object, claim = "data") =>
    object(
      "StatefulSet",
      name,
      template(plain, {
        ...spec,
        volumeClaimTemplates: [{ metadata: { name: claim } }],
      }),
    )
  const claim = (name: string): UsedTarget => ({
    kind: "PersistentVolumeClaim",
    name,
  })
  expect(
    users(claim("data-web-0"), { workloads: [set("web", { replicas: 0 })] }),
  ).toEqual([
    [
      "StatefulSet/web",
      "volumeClaimTemplate data, replica 0 (not in use at the current scale)",
    ],
  ])
  const shifted = {
    workloads: [set("web", { replicas: 2, ordinals: { start: 5 } })],
  }
  expect(users(claim("data-web-6"), shifted)[0][1]).toBe(
    "volumeClaimTemplate data, replica 6",
  )
  for (const at of [4, 7])
    expect(users(claim(`data-web-${at}`), shifted)[0][1]).toContain(
      "not in use",
    )
  // Names not in the ordinal form.
  for (const name of ["data-web-01", "data-web-", "data-web-x"])
    expect(users(claim(name), shifted)).toEqual([])
  // A name that matches two StatefulSets shows both.
  expect(
    users(claim("data-web-a-0"), {
      workloads: [set("web-a", {}), set("a", {}, "data-web")],
    }).map(([name]) => name),
  ).toEqual(["StatefulSet/a", "StatefulSet/web-a"])
  // On the Pod side it becomes a volume written by name, but no row is added.
  expect(
    users(claim("data-web-0"), {
      workloads: [set("web", { replicas: 1 })],
      pods: [
        object("Pod", "web-0", {
          owner: ["StatefulSet", "web"],
          spec: {
            ...plain,
            volumes: [
              {
                name: "data",
                persistentVolumeClaim: { claimName: "data-web-0" },
              },
            ],
          },
        }),
      ],
    }),
  ).toEqual([["StatefulSet/web", "volumeClaimTemplate data, replica 0"]])
})

it("traces ephemeral PVCs from the Pod to its owner", () => {
  const spec = {
    containers: [{ name: "app", volumeMounts: [{ name: "tmp" }] }],
    volumes: [{ name: "tmp", ephemeral: {} }],
  }
  expect(
    users(
      { kind: "PersistentVolumeClaim", name: "agent-x-tmp" },
      {
        workloads: [object("DaemonSet", "agent", template(spec))],
        pods: [
          object("Pod", "agent-x", { owner: ["DaemonSet", "agent"], spec }),
        ],
      },
    ),
  ).toEqual([["DaemonSet/agent", "ephemeral volume tmp"]])
})

it("describes when changes apply by delivery method and owner kind", () => {
  const spec = {
    initContainers: [{ name: "setup", volumeMounts: [{ name: "conf" }] }],
    containers: [
      {
        name: "app",
        envFrom: [{ configMapRef: { name: "conf" } }],
        volumeMounts: [{ name: "conf" }, { name: "conf", subPath: "a" }],
      },
    ],
    volumes: [{ name: "conf", configMap: { name: "conf" } }],
  }
  const effects = (kind: string, extra: object) =>
    users(CONF, { workloads: [object(kind, "x", { ...extra })] }).map((row) =>
      row.slice(1),
    )
  expect(effects("Deployment", template(spec))).toEqual([
    // An init container runs only once, so it does not re-read even through a volume.
    ["envFrom; volume conf (init container)", "After Pod restart"],
    ["volume conf", "Automatically, after a short delay"],
    ["volume conf (subPath)", "After Pod restart (subPath)"],
  ])
  expect(effects("CronJob", { spec: { jobTemplate: template(spec) } })).toEqual(
    [
      [
        "envFrom; volume conf (init container), conf, conf (subPath)",
        "On the next Job run",
      ],
    ],
  )
  expect(effects("Job", template(spec))[0][1]).toBe(
    "Only in Pods created from now on",
  )
  expect(
    users(
      { kind: "Secret", name: "nfs" },
      {
        workloads: [
          object(
            "Deployment",
            "x",
            template({
              ...plain,
              volumes: [
                { name: "v", csi: { nodePublishSecretRef: { name: "nfs" } } },
              ],
            }),
          ),
        ],
      },
    )[0][2],
  ).toBe("Depends on the volume driver")
})

it("does not count finished Pods and Jobs, but keeps the CronJob template", () => {
  const done = {
    status: { conditions: [{ type: "Complete", status: "True" }] },
  }
  const lists = {
    workloads: [
      object("CronJob", "report", {
        spec: { jobTemplate: template(env("conf")) },
      }),
      object("Job", "report-1", {
        owner: ["CronJob", "report"],
        ...template(env("conf")),
        ...done,
      }),
      object("Job", "once", { ...template(env("conf")), ...done }),
    ],
    pods: [
      object("Pod", "report-1-a", {
        owner: ["Job", "report-1"],
        spec: env("conf"),
        status: { phase: "Succeeded" },
      }),
      object("Pod", "evicted", {
        spec: env("conf"),
        status: { phase: "Failed" },
      }),
      object("Pod", "alone", { spec: env("conf") }),
    ],
  }
  expect(users(CONF, lists)).toEqual([
    ["CronJob/report", "env A", "On the next Job run"],
    ["Pod/alone", "env A", "After Pod restart"],
  ])
})

it("groups Pods owned by unread kinds under the owner name, and gives static Pods their own row", () => {
  expect(
    users(CONF, {
      workloads: [
        object("ReplicaSet", "api-1", {
          owner: ["Rollout", "api", "argoproj.io/v1alpha1"],
          ...template(env("conf")),
        }),
      ],
      pods: [
        ...["a", "b"].map((name) =>
          object("Pod", name, {
            owner: ["ReplicaSet", "api-1"],
            spec: env("conf"),
          }),
        ),
        object("Pod", "static-k3s", {
          owner: ["Node", "k3s", "v1"],
          spec: env("conf"),
        }),
      ],
    }),
  ).toEqual([
    ["Pod/static-k3s", "env A", "After Pod restart"],
    ["Rollout/api (2 pods)", "env A", "After Pod restart"],
  ])
})

const APP: [string, string, string] = ["App", "cr", "example.com/v1"]

it("for workloads owned by unread kinds, gives the workload that was read its own row, keeping old revisions and apply timing", () => {
  const lists = {
    workloads: [
      object("Deployment", "dep", { owner: APP, ...template(env("new")) }),
      object("ReplicaSet", "dep-1", {
        owner: ["Deployment", "dep"],
        ...template(env("conf")),
      }),
      object("CronJob", "report", {
        owner: APP,
        spec: { jobTemplate: template(env("conf")) },
      }),
    ],
  }
  expect(users(CONF, lists)).toEqual([
    ["CronJob/report", "env A", "On the next Job run"],
    ["Deployment/dep", "env A", "earlier revisions only", "After Pod restart"],
  ])
  expect(users({ kind: "ConfigMap", name: "new" }, lists)).toEqual([
    ["Deployment/dep", "env A", "After Pod restart"],
  ])
})

it("groups Jobs and Pods owned by unread kinds under the owner, splitting apply timing", () => {
  const lists = (owner: [string, string, string?]) => ({
    workloads: [object("Job", "run", { owner, ...template(env("conf")) })],
    pods: [
      object("Pod", "run-a", { owner: ["Job", "run"], spec: env("conf") }),
      object("Pod", "b", { owner, spec: env("conf") }),
    ],
  })
  expect(users(CONF, lists(APP))).toEqual([
    ["App/cr (1 pods)", "env A", "After Pod restart"],
    ["App/cr (1 pods)", "env A", "Only in Pods created from now on"],
  ])
  // Even if the CronJob cannot be read, it is known that the next Job reads the current value.
  expect(
    users(CONF, { workloads: lists(["CronJob", "report"]).workloads }),
  ).toEqual([["CronJob/report (0 pods)", "env A", "On the next Job run"]])
})

it("does not count terminating Pods, but keeps their reference on the row", () => {
  const pod = (name: string, deleted: boolean) => {
    const body = object("Pod", name, {
      owner: ["ReplicaSet", "web-1"],
      spec: env("conf"),
    })
    return deleted
      ? {
          ...body,
          metadata: { ...body.metadata, deletionTimestamp: "2026-12-01" },
        }
      : body
  }
  const [user] = usersOf(CONF, {
    workloads: [object("ReplicaSet", "web-1", template(env("conf")))],
    pods: [pod("old", true), pod("new", false)],
    serviceAccounts: [],
    ingresses: [],
  })
  expect(user.pods).toEqual([pod("new", false)])
  expect(
    users(CONF, { pods: [pod("old", true)] }).map(([name]) => name),
  ).toEqual(["ReplicaSet/web-1 (0 pods)"])
})

it("writes only the kinds that were read as the checked range", () => {
  const workloads = ["Deployments", "Jobs"]
  expect(checkedNote(["Pods", ...workloads, "Ingresses"], workloads)).toBe(
    "Checked in this namespace: Pods, workloads, Ingresses.",
  )
  expect(checkedNote(["Pods", "Jobs"], workloads)).toBe(
    "Checked in this namespace: Pods, Jobs.",
  )
  expect(checkedNote([], workloads)).toBe("")
})

it("writes the unchecked range and unreadable kinds, and never says unused", () => {
  const failed = [{ what: "CronJobs", reason: "forbidden" }]
  const notes = uncheckedNotes(CONF, failed)
  expect(notes).toContain("Not checked: CronJobs (forbidden)")
  expect(notes.join(" ")).toContain("custom resources")
  expect(notes.join(" ")).not.toContain("RoleBindings")
  const account = { kind: "ServiceAccount", name: "x" } as const
  expect(uncheckedNotes(account, []).join(" ")).toContain("RoleBindings")
  for (const kind of ["ConfigMap", "Secret"] as const)
    for (const partial of [true, false])
      expect(noUsersNote({ kind, name: "x" }, partial)).not.toMatch(/unused/i)
  expect(noUsersNote({ kind: "Secret", name: "x" }, false)).toContain(
    "Ingresses",
  )
})
