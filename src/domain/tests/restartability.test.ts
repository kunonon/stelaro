import { expect, it } from "vitest"
import type { Check } from "@/domain/references"
import {
  type RestartFacts,
  restartFindings,
  restartTargets,
} from "@/domain/restartability"

const workload = (
  kind: string,
  name: string,
  pod: Record<string, unknown> = {},
  spec: Record<string, unknown> = {},
) => ({
  apiVersion: kind === "CronJob" || kind === "Job" ? "batch/v1" : "apps/v1",
  kind,
  metadata: { name, namespace: "shop", uid: name },
  spec: {
    replicas: 1,
    ...spec,
    ...(kind === "CronJob"
      ? { jobTemplate: { spec: { template: { spec: podSpec(pod) } } } }
      : { template: { spec: podSpec(pod) } }),
  },
})
const podSpec = (pod: Record<string, unknown>) => ({
  containers: [{ name: "app" }],
  ...pod,
})
const env = (...refs: [string, string, boolean?][]) => ({
  containers: [
    {
      name: "app",
      env: refs.map(([name, key, optional]) => ({
        name: "A",
        valueFrom: { configMapKeyRef: { name, key, optional } },
      })),
    },
  ],
})
const FOUND: Check = { state: "found", object: {} }
const facts = (
  checks: Record<string, Check>,
  rest: Partial<RestartFacts> = {},
): RestartFacts => ({
  check: (_, reference) => checks[reference] ?? FOUND,
  nodes: [{ labels: { disk: "ssd" } }],
  labels: () => ({ labels: {} }),
  ...rest,
})
const run = (objects: unknown[], given: RestartFacts) => {
  const { failing, idle, unknown, notes } = restartFindings(
    restartTargets(objects),
    given,
  )
  const lines = (rows: typeof failing) =>
    rows.map(({ name, lines }) => [name, ...lines])
  return {
    failing: lines(failing),
    idle: lines(idle),
    unknown: lines(unknown),
    notes: lines(notes),
  }
}
const NOTHING = { failing: [], idle: [], unknown: [], notes: [] }

it("reports missing required targets, keys, PriorityClass and RuntimeClass with the field that names them", () => {
  const objects = [
    workload("Deployment", "web", {
      ...env(["conf", "level"], ["conf", "extra", true]),
      priorityClassName: "high",
      runtimeClassName: "gvisor",
      serviceAccountName: "robot",
    }),
    workload("CronJob", "nightly", env(["gone", "a"])),
  ]
  expect(
    run(
      objects,
      facts({
        "ConfigMap/conf": { state: "found", object: { data: { a: null } } },
        "ConfigMap/gone": { state: "missing" },
        "PriorityClass/high": { state: "missing" },
        "RuntimeClass/gvisor": { state: "missing" },
        "ServiceAccount/robot": { state: "missing" },
      }),
    ),
  ).toEqual({
    ...NOTHING,
    failing: [
      [
        "web",
        "Key level was not found in ConfigMap conf (env A)",
        "ServiceAccount robot was not found (serviceAccountName)",
        "PriorityClass high was not found (priorityClassName)",
        "RuntimeClass gvisor was not found (runtimeClassName)",
      ],
      ["nightly", "ConfigMap gone was not found (env A)"],
    ],
  })
  expect(
    run(
      objects,
      facts({
        "ConfigMap/conf": { state: "found", object: { data: { level: null } } },
      }),
    ),
  ).toEqual({
    ...NOTHING,
    failing: [["nightly", "Key a was not found in ConfigMap gone (env A)"]],
  })
})

it("does not count a DaemonSet with no matching Node as a failure, and separates 0 replicas and suspended", () => {
  const pod = { nodeSelector: { gpu: "yes" } }
  const found = run(
    [
      workload("Deployment", "web", pod),
      workload("Deployment", "ssd", { nodeSelector: { disk: "ssd" } }),
      workload("DaemonSet", "driver", pod),
      workload("Deployment", "zero", pod, { replicas: 0 }),
      workload("CronJob", "paused", pod, { suspend: true }),
    ],
    facts({}),
  )
  const line = "No current Node matches nodeSelector gpu=yes"
  expect(found).toEqual({
    failing: [["web", line]],
    idle: [
      ["zero", "Scaled to 0 replicas", line],
      ["paused", "Suspended", line],
    ],
    unknown: [],
    notes: [["driver", `${line}, so no Pods are created`]],
  })
})

it("does not call unverifiable things, or things that may work without it, failures", () => {
  const found = run(
    [
      workload("Deployment", "web", {
        ...env(["conf", "a"]),
        nodeSelector: { gpu: "yes" },
      }),
      workload(
        "StatefulSet",
        "db",
        {},
        {
          volumeClaimTemplates: [
            { metadata: { name: "data" }, spec: { storageClassName: "fast" } },
          ],
        },
      ),
    ],
    facts(
      {
        "ConfigMap/conf": { state: "unknown", reason: "forbidden" },
        "StorageClass/fast": { state: "missing" },
        "ServiceAccount/default": {
          state: "found",
          object: { imagePullSecrets: [{ name: "registry" }] },
        },
        "Secret/registry": { state: "missing" },
      },
      {
        nodes: { unread: "forbidden" },
        labels: () => ({ unread: "not found" }),
      },
    ),
  )
  const pull =
    "Secret registry was not found (imagePullSecrets (via ServiceAccount/default)). The image may still be available without it."
  const security = "Pod Security of namespace shop was not checked: not found"
  expect(found).toEqual({
    ...NOTHING,
    unknown: [
      [
        "web",
        "ConfigMap conf was not checked (env A): forbidden",
        pull,
        "nodeSelector gpu=yes was not checked: forbidden",
        security,
      ],
      [
        "db",
        "StorageClass fast was not found (volumeClaimTemplate data). It matters only for new volume claims.",
        pull,
        security,
      ],
    ],
  })
})

it("Pod Security fails only what written values prove noncompliant, and does not judge unwritten fields", () => {
  const labels = (level: string) => () => ({
    labels: { "pod-security.kubernetes.io/enforce": level },
  })
  const root = workload("Deployment", "root", {
    hostNetwork: true,
    securityContext: {
      runAsNonRoot: true,
      seccompProfile: { type: "RuntimeDefault" },
    },
    containers: [
      {
        name: "app",
        securityContext: {
          allowPrivilegeEscalation: true,
          capabilities: { drop: ["ALL"] },
        },
      },
    ],
  })
  expect(run([root], facts({}, { labels: labels("restricted") }))).toEqual({
    ...NOTHING,
    failing: [
      [
        "root",
        "Namespace shop enforces the restricted Pod Security level: hostNetwork is true; container app: allowPrivilegeEscalation is not false",
      ],
    ],
  })
  const bare = workload("Deployment", "bare")
  const found = run([bare], facts({}, { labels: labels("restricted") }))
  expect(found.failing).toEqual([])
  expect(found.unknown[0][1]).toContain(
    "and the template does not set what the level requires: container app: allowPrivilegeEscalation is not false",
  )
  expect(run([bare], facts({}, { labels: labels("baseline") }))).toEqual(
    NOTHING,
  )
  // Part of restricted does not apply to Windows Pods.
  const windows = workload("Deployment", "win", { os: { name: "windows" } })
  expect(run([windows], facts({}, { labels: labels("restricted") }))).toEqual(
    NOTHING,
  )
})

it("does not check finished Jobs, terminating objects or owned ReplicaSets", () => {
  const owned = workload("ReplicaSet", "web-1")
  const leaving = workload("Deployment", "leaving")
  const names = restartTargets([
    {
      ...owned,
      metadata: {
        ...owned.metadata,
        ownerReferences: [{ kind: "Deployment", controller: true, uid: "d" }],
      },
    },
    workload("ReplicaSet", "alone"),
    { ...leaving, metadata: { ...leaving.metadata, deletionTimestamp: "x" } },
    {
      ...workload("Job", "done"),
      status: { conditions: [{ type: "Complete", status: "True" }] },
    },
    workload("Job", "running"),
  ]).map(({ name }) => name)
  expect(names).toEqual(["alone", "running"])
})
