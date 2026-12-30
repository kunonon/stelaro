import { expect, it } from "vitest"
import { templateDiffOf } from "@/domain/template-diff"

const TOKEN = { name: "kube-api-access-abc12", projected: {} }
const TOKEN_MOUNT = {
  name: "kube-api-access-abc12",
  mountPath: "/var/run/secrets/kubernetes.io/serviceaccount",
}
const taint = (key: string, more: object = { tolerationSeconds: 300 }) => ({
  key: `node.kubernetes.io/${key}`,
  operator: "Exists",
  effect: "NoExecute",
  ...more,
})
// What was added to Pods of every kind on the development cluster.
const ALWAYS = {
  nodeName: "k3s",
  priority: 0,
  preemptionPolicy: "PreemptLowerPriority",
  enableServiceLinks: true,
  serviceAccount: "default",
  serviceAccountName: "default",
  volumes: [TOKEN],
  tolerations: [taint("not-ready"), taint("unreachable")],
}
const template = (container: object = {}, spec: object = {}) => ({
  metadata: { creationTimestamp: null, labels: { app: "web" } },
  spec: { containers: [{ name: "app", image: "a:1", ...container }], ...spec },
})
const podOf = (
  container: object = {},
  spec: object = {},
  metadata: object = {},
) => ({
  metadata: { name: "web-0", labels: { app: "web" }, ...metadata },
  spec: {
    ...ALWAYS,
    containers: [
      { name: "app", image: "a:1", volumeMounts: [TOKEN_MOUNT], ...container },
    ],
    ...spec,
  },
})
const changes = (
  pod: unknown,
  from: unknown = template(),
  owner = "ReplicaSet",
  account: unknown = null,
) =>
  templateDiffOf(pod, from, owner, account).changes.map(
    ({ field, template, pod, source }) =>
      `${field}: ${template} -> ${pod} (${source})`,
  )

it("always-added items are classified as Added by Kubernetes", () => {
  const { changes, added } = templateDiffOf(
    podOf(),
    template(),
    "ReplicaSet",
    null,
  )
  expect(changes).toEqual([])
  expect(added.map(({ field }) => field).sort()).toEqual([
    "spec.containers[app].volumeMounts[kube-api-access-abc12]",
    "spec.enableServiceLinks",
    "spec.nodeName",
    "spec.preemptionPolicy",
    "spec.priority",
    "spec.serviceAccount",
    "spec.serviceAccountName",
    "spec.tolerations[0]",
    "spec.tolerations[1]",
    "spec.volumes[kube-api-access-abc12]",
  ])
})

it("items StatefulSet, DaemonSet and Job controllers add are separated only when they own it", () => {
  const stateful = podOf(
    {},
    {
      hostname: "web-0",
      subdomain: "web",
      volumes: [
        { name: "data", persistentVolumeClaim: { claimName: "data-web-0" } },
        TOKEN,
      ],
    },
    {
      labels: {
        app: "web",
        "controller-revision-hash": "web-1",
        "statefulset.kubernetes.io/pod-name": "web-0",
      },
    },
  )
  expect(changes(stateful, template(), "StatefulSet")).toEqual([])
  expect(changes(stateful)).toContain(
    "spec.hostname: Not set -> web-0 (Source can't be determined)",
  )

  const daemon = podOf(
    {},
    {
      affinity: {
        nodeAffinity: {
          requiredDuringSchedulingIgnoredDuringExecution: {
            nodeSelectorTerms: [
              { matchFields: [{ key: "metadata.name", values: ["k3s"] }] },
            ],
          },
        },
      },
      tolerations: [
        taint("not-ready", {}),
        taint("disk-pressure", { effect: "NoSchedule" }),
      ],
    },
  )
  expect(changes(daemon, template(), "DaemonSet")).toEqual([])
  expect(changes(daemon)).toHaveLength(3)

  const indexed = podOf({
    env: [{ name: "JOB_COMPLETION_INDEX", valueFrom: { fieldRef: {} } }],
  })
  expect(changes(indexed, template(), "Job")).toEqual([])
  expect(changes(indexed)).toHaveLength(1)
})

it("separates Node conditions DaemonSet replaced, including removed ones, keeping other affinity differences", () => {
  const REQUIRED = "requiredDuringSchedulingIgnoredDuringExecution"
  const PREFERRED = "preferredDuringSchedulingIgnoredDuringExecution"
  const os = { key: "os", operator: "In", values: ["linux"] }
  const from = template(
    {},
    {
      affinity: {
        nodeAffinity: {
          [REQUIRED]: {
            nodeSelectorTerms: [
              { matchExpressions: [os] },
              { matchExpressions: [{ ...os, key: "arch" }] },
            ],
          },
        },
      },
    },
  )
  const placed = (more: object = {}) =>
    podOf(
      {},
      {
        affinity: {
          nodeAffinity: {
            [REQUIRED]: {
              nodeSelectorTerms: [
                { matchFields: [{ key: "metadata.name", values: ["k3s"] }] },
              ],
            },
            ...more,
          },
        },
      },
    )
  expect(changes(placed(), from, "DaemonSet")).toEqual([])
  const extra = placed({
    [PREFERRED]: [{ weight: 1, preference: { matchExpressions: [os] } }],
  })
  for (const before of [from, template()]) {
    const left = changes(extra, before, "DaemonSet")
    expect(left).toHaveLength(1)
    expect(left[0]).toContain(PREFERRED)
  }
  // Without the destination Node name, it cannot be said the controller removed it.
  expect(changes(podOf(), from, "DaemonSet").length).toBeGreaterThan(0)
})

it("separates hostPort of hostNetwork Pods only when equal to containerPort", () => {
  const from = template({ ports: [{ containerPort: 9100 }] })
  const pod = (hostPort: number, hostNetwork = true) =>
    podOf({ ports: [{ containerPort: 9100, hostPort }] }, { hostNetwork })
  const host = template(
    { ports: [{ containerPort: 9100 }] },
    { hostNetwork: true },
  )
  expect(changes(pod(9100), host)).toEqual([])
  expect(changes(pod(9200), host)).toHaveLength(1)
  expect(changes(pod(9100, false), from).join()).toContain("hostPort")
})

it("shows origin of LimitRange, Resize, Debug, ServiceAccount and later writes from evidence in the Pod", () => {
  const field = (path: object) => ({ "f:metadata": path })
  const pod = podOf(
    {
      resources: {
        limits: { cpu: "80m", memory: "64Mi" },
        requests: { cpu: "50m", memory: "8Mi" },
      },
    },
    {
      imagePullSecrets: [{ name: "pull-me" }],
      ephemeralContainers: [{ name: "debugger", image: "busybox" }],
    },
    {
      labels: { app: "web", team: "ops", injected: "yes" },
      annotations: {
        "kubernetes.io/limit-ranger":
          "LimitRanger plugin set: memory request for container app; memory limit for container app",
      },
      managedFields: [
        {
          manager: "kube-controller-manager",
          fieldsV1: field({
            "f:ownerReferences": {},
            "f:labels": { "f:app": {}, "f:injected": {} },
          }),
        },
        {
          manager: "kubectl-label",
          fieldsV1: field({ "f:labels": { "f:team": {} } }),
        },
        {
          manager: "stelaro",
          subresource: "resize",
          fieldsV1: {
            "f:spec": {
              "f:containers": {
                'k:{"name":"app"}': {
                  "f:resources": { "f:limits": { "f:cpu": {} } },
                },
              },
            },
          },
        },
      ],
    },
  )
  const from = template({ resources: { limits: { cpu: "50m" } } })
  expect(
    changes(pod, from, "ReplicaSet", {
      imagePullSecrets: [{ name: "pull-me" }],
    }),
  ).toEqual([
    "metadata.labels.team: Not set -> ops (Written later by kubectl-label)",
    // What a webhook adds within the create request counts as the creator's.
    "metadata.labels.injected: Not set -> yes (Source can't be determined)",
    "metadata.annotations[kubernetes.io/limit-ranger]: Not set -> LimitRanger plugin set: memory request for container app; memory limit for conta… (LimitRange)",
    // requests.cpu was not written, so it got the 50m of limits. Classified with what Kubernetes
    // added.
    "spec.containers[app].resources.limits.cpu: 50m -> 80m (Resize (stelaro))",
    "spec.containers[app].resources.limits.memory: Not set -> 64Mi (LimitRange)",
    "spec.containers[app].resources.requests.memory: Not set -> 8Mi (LimitRange)",
    "spec.imagePullSecrets[pull-me]: Not set -> pull-me (ServiceAccount)",
    "spec.ephemeralContainers[debugger]: Not set -> busybox (Debug)",
  ])
})

it("shows added sidecars, env vars and mounts one by one with distinguishing values", () => {
  const pod = podOf({
    env: [{ name: "PROXY", value: "on" }],
    volumeMounts: [{ name: "certs", mountPath: "/certs" }, TOKEN_MOUNT],
  })
  pod.spec.containers.push({
    name: "proxy",
    image: "envoy:1",
    volumeMounts: [],
  })
  expect(changes(pod)).toEqual([
    "spec.containers[app].volumeMounts[certs]: Not set -> /certs (Source can't be determined)",
    "spec.containers[app].env[PROXY]: Not set -> on (Source can't be determined)",
    "spec.containers[proxy]: Not set -> envoy:1 (Source can't be determined)",
  ])
})

it("shows removed items, not empty groups or quantities differing only in spelling", () => {
  const from = {
    ...template({ command: ["run"], resources: { limits: { cpu: "0.5" } } }),
    $patch: "replace",
  }
  const pod = podOf(
    { resources: { limits: { cpu: "500m" }, requests: { cpu: "500m" } } },
    { securityContext: {} },
  )
  expect(changes(pod, from)).toEqual([
    "spec.containers[app].command[0]: run -> Not set (Source can't be determined)",
  ])
})

it("added tolerations shifting positions do not count template ones as differing", () => {
  const gpu = { key: "gpu", operator: "Exists" }
  const spot = { key: "spot", value: "yes", effect: "NoSchedule" }
  const pod = podOf({}, { tolerations: [spot, gpu, ...ALWAYS.tolerations] })
  expect(changes(pod, template({}, { tolerations: [gpu] }))).toEqual([
    "spec.tolerations[0]: Not set -> spot=yes:NoSchedule (Source can't be determined)",
  ])
})

it("for secret-looking values, shows only that they differ", () => {
  const from = template({
    env: [
      { name: "DB_PASSWORD", value: "old-secret" },
      { name: "URL", value: "postgres://u:old-secret@db" },
    ],
  })
  const pod = podOf(
    {
      env: [
        { name: "DB_PASSWORD", value: "new-secret" },
        { name: "URL", value: "postgres://u:new-secret@db" },
        { name: "API_TOKEN", value: "new-secret" },
      ],
    },
    {},
    { annotations: { "example.com/token": "new-secret" } },
  )
  const { changes: found } = templateDiffOf(pod, from, "ReplicaSet", null)
  expect(found.map(({ field, pod }) => [field, pod])).toEqual([
    ["metadata.annotations[example.com/token]", "<hidden>"],
    ["spec.containers[app].env[DB_PASSWORD].value", "<hidden, changed>"],
    ["spec.containers[app].env[URL].value", "<hidden, changed>"],
    ["spec.containers[app].env[API_TOKEN]", "<hidden>"],
  ])
  expect(JSON.stringify(found)).not.toMatch(/old-secret|new-secret/)
})
