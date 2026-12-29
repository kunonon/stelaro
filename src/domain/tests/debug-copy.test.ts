import { expect, it } from "vitest"
import { debugCopyOf } from "@/domain/debug-copy"
import {
  nameSuffix,
  TEMPORARY_LABEL,
  temporaryPodName,
  WAIT_COMMAND,
} from "@/domain/temporary-pod"

const probe = { httpGet: { port: 80 } }
const pod = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: {
    name: "web-1",
    namespace: "shop",
    uid: "u1",
    labels: { app: "web" },
    annotations: { "argocd.argoproj.io/tracking-id": "x" },
    ownerReferences: [{ kind: "ReplicaSet", name: "web" }],
    finalizers: ["example.com/hold"],
  },
  spec: {
    nodeName: "node-1",
    priority: 100,
    priorityClassName: "high",
    serviceAccountName: "web",
    schedulingGates: [{ name: "gate" }],
    ephemeralContainers: [{ name: "debugger-abcde" }],
    initContainers: [
      { name: "migrate", command: ["migrate"] },
      { name: "proxy", restartPolicy: "Always", startupProbe: probe },
    ],
    containers: [
      {
        name: "app",
        image: "web:1",
        command: ["web"],
        args: ["--port=80"],
        lifecycle: { postStart: {} },
        livenessProbe: probe,
        readinessProbe: probe,
        startupProbe: probe,
        ports: [{ containerPort: 80, hostPort: 8080 }],
        env: [
          {
            name: "PASSWORD",
            valueFrom: { secretKeyRef: { name: "db", key: "password" } },
          },
          {
            name: "VERSION",
            valueFrom: { fieldRef: { fieldPath: "metadata.labels['v']" } },
          },
        ],
      },
      { name: "side", args: ["run"], livenessProbe: probe },
    ],
    volumes: [
      { name: "data", persistentVolumeClaim: { claimName: "web-data" } },
      { name: "host", hostPath: { path: "/var/log" } },
      { name: "share", nfs: { server: "nas" } },
      { name: "conf", configMap: { name: "web" } },
      { name: "tmp", emptyDir: {} },
    ],
  },
  status: { phase: "Running" },
}

const make = (keepInit = true) =>
  debugCopyOf(pod, { container: "app", name: "web-1-debug-abcde", keepInit })
const facts = (keepInit?: boolean) =>
  Object.fromEntries(
    make(keepInit).facts.map(({ title, items }) => [title, items]),
  )

it("replaces only the selected container's start command with a wait, and removes management info, probes and placement", () => {
  const { metadata, spec, status } = make().manifest as Record<
    string,
    Record<string, unknown>
  >
  expect(metadata).toEqual({
    name: "web-1-debug-abcde",
    namespace: "shop",
    labels: { [TEMPORARY_LABEL]: "debug-copy" },
  })
  expect(status).toBeUndefined()
  for (const removed of [
    "nodeName",
    "priority",
    "schedulingGates",
    "ephemeralContainers",
  ])
    expect(spec).not.toHaveProperty(removed)
  expect(spec.activeDeadlineSeconds).toBe(28800)
  expect(spec.volumes).toEqual(pod.spec.volumes)
  expect(spec.serviceAccountName).toBe("web")
  expect(spec.containers).toEqual([
    {
      name: "app",
      image: "web:1",
      command: WAIT_COMMAND,
      ports: pod.spec.containers[0].ports,
      env: pod.spec.containers[0].env,
    },
    { name: "side", args: ["run"] },
  ])
  // Commands of init containers, including sidecars, are not changed.
  expect(spec.initContainers).toEqual([
    { name: "migrate", command: ["migrate"] },
    { name: "proxy", restartPolicy: "Always" },
  ])
  // The original Pod is not rewritten.
  expect(pod.spec.containers[0].command).toEqual(["web"])
})

it("if not running init containers is chosen, leaves them out of the copy", () => {
  const { manifest, initContainers } = make(false)
  expect(manifest.spec).not.toHaveProperty("initContainers")
  expect(initContainers).toEqual(["migrate", "proxy"])
  // Shows before creating that sidecars are also dropped.
  expect(facts(false)["Removed from the copy"]).toContain(
    "Init containers: migrate, proxy (sidecar)",
  )
  expect(facts()["Removed from the copy"].join()).not.toContain("migrate")
  expect(facts(false)["Containers that start with their own command"]).toEqual([
    "side",
  ])
})

it("before creating, lists what is removed, what remains, shared volumes, containers that start, and the deadline", () => {
  const shown = facts()
  const removed = shown["Removed from the copy"].join("\n")
  for (const word of ["Labels", "Annotations", "Owner references", "probes"])
    expect(removed).toContain(word)
  expect(removed).toContain("VERSION")
  const kept = shown["Kept in the copy"].join("\n")
  for (const word of [
    "environment variables",
    "ServiceAccount web",
    "Secrets: db",
    "Volumes: data, host, share, conf, tmp",
    "Priority class high",
  ])
    expect(kept).toContain(word)
  const shared = shown["Storage shared with the original pod"].join("\n")
  expect(shared).toContain("data (PersistentVolumeClaim web-data)")
  expect(shared).toContain("host (/var/log on the node)")
  expect(shared).toContain("share (nfs)")
  expect(shared).not.toContain("conf")
  expect(shown["Created empty for the copy"]).toEqual(["Volume tmp"])
  expect(shown["Containers that start with their own command"]).toEqual([
    "migrate (init)",
    "proxy (init)",
    "side",
  ])
  expect(shown["Uses the network of the node"][0]).toContain("Host port 8080")
  expect(shown["Time limit"][0]).toContain("8 hours")
})

it("the copy name is up to 63 characters; a long original name is shortened without trailing separators", () => {
  expect(temporaryPodName("web-1", "debug", "abcde")).toBe("web-1-debug-abcde")
  const long = temporaryPodName(`${"a".repeat(50)}-b`, "debug", "abcde")
  expect(long).toBe(`${"a".repeat(50)}-debug-abcde`)
  expect(temporaryPodName("x".repeat(200), "debug", "abcde").length).toBe(63)
  expect(nameSuffix(() => 0.999)).toMatch(/^[a-z0-9]{5}$/)
})
