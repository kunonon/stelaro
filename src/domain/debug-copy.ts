// A copy for investigating a Pod that fails to start (modeled on kubectl debug --copy-to). Builds
// the body to send and the list shown before creating together.
import { isRecord, list, record, text } from "@/domain/json"
import { podSecurityOf } from "@/domain/pod-security"
import {
  TEMPORARY_LABEL,
  TEMPORARY_POD_SECONDS,
  WAIT_COMMAND,
} from "@/domain/temporary-pod"

export interface CopyFacts {
  title: string
  items: string[]
}

export interface DebugCopy {
  manifest: Record<string, unknown>
  // Names of init containers in the original Pod.
  initContainers: string[]
  facts: CopyFacts[]
}

const PROBES = ["livenessProbe", "readinessProbe", "startupProbe"]

export const without = (
  value: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(value).filter(([key]) => !keys.includes(key)),
  )

export const names = (value: unknown) =>
  list(value)
    .filter(isRecord)
    .map(({ name }) => text(name))

// Whether it is a volume whose backing the copy shares with the original Pod. ConfigMap, Secret and
// so on are not writable, and emptyDir and ephemeral are newly created.
export const COPIED_VOLUMES = [
  "configMap",
  "secret",
  "projected",
  "downwardAPI",
  "image",
]
export const FRESH_VOLUMES = ["emptyDir", "ephemeral"]

export function volumeText(volume: Record<string, unknown>): string {
  const claim = text(record(volume.persistentVolumeClaim).claimName)
  const path = text(record(volume.hostPath).path)
  const type = Object.keys(volume).find((key) => key !== "name") ?? "unknown"
  return claim
    ? `${text(volume.name)} (PersistentVolumeClaim ${claim})`
    : path
      ? `${text(volume.name)} (${path} on the node)`
      : `${text(volume.name)} (${type})`
}

export function debugCopyOf(
  pod: unknown,
  {
    container: target,
    name,
    keepInit,
  }: { container: string; name: string; keepInit: boolean },
): DebugCopy {
  const metadata = record(record(pod).metadata)
  const spec = record(record(pod).spec)
  const initContainers = names(spec.initContainers)
  const copied = (value: unknown) =>
    list(value)
      .filter(isRecord)
      .map((container) =>
        container.name === target
          ? {
              ...without(container, [...PROBES, "args", "lifecycle"]),
              command: [...WAIT_COMMAND],
            }
          : without(container, PROBES),
      )
  const containers = copied(spec.containers)
  const inits = keepInit ? copied(spec.initContainers) : []
  const kept = without(spec, [
    // Placement is chosen again. The API server redecides priority and preemptionPolicy from the
    // priority class name.
    "nodeName",
    "priority",
    "preemptionPolicy",
    "schedulingGates",
    "ephemeralContainers",
    "initContainers",
  ])
  const manifest = {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name,
      namespace: text(metadata.namespace),
      labels: { [TEMPORARY_LABEL]: "debug-copy" },
    },
    spec: {
      ...kept,
      ...(inits.length > 0 ? { initContainers: inits } : {}),
      containers,
      activeDeadlineSeconds: TEMPORARY_POD_SECONDS,
    },
  }

  const all = [...list(spec.containers), ...list(spec.initContainers)].filter(
    isRecord,
  )
  const has = (keys: readonly string[]) =>
    all.some((container) => keys.some((key) => container[key] !== undefined))
  const volumes = list(spec.volumes).filter(isRecord)
  const shared = volumes.filter(
    (volume) =>
      ![...COPIED_VOLUMES, ...FRESH_VOLUMES].some((key) => key in volume),
  )
  const fresh = volumes.filter((volume) =>
    FRESH_VOLUMES.some((key) => key in volume),
  )
  const security = podSecurityOf(manifest)
  // Environment variables reading labels and annotations become empty in the copy.
  const emptied = [...containers, ...inits].flatMap((container) =>
    list((container as Record<string, unknown>).env)
      .filter(isRecord)
      .filter(({ valueFrom }) =>
        /^metadata\.(labels|annotations)/.test(
          text(record(record(valueFrom).fieldRef).fieldPath),
        ),
      )
      .map(({ name }) => text(name)),
  )
  const hostPorts = [...containers, ...inits].flatMap((container) =>
    list((container as Record<string, unknown>).ports)
      .map((port) => record(port).hostPort)
      .filter((port): port is number => typeof port === "number" && port > 0),
  )
  const others = names(containers).filter((other) => other !== target)
  const priority = text(spec.priorityClassName)
  // Sidecars are dropped too, so make it clear that reproduction of traffic and logs changes.
  const dropped = keepInit
    ? []
    : list(spec.initContainers)
        .filter(isRecord)
        .map(({ name, restartPolicy }) =>
          restartPolicy === "Always" ? `${text(name)} (sidecar)` : text(name),
        )
  const facts: CopyFacts[] = [
    {
      title: "Removed from the copy",
      items: [
        `The start command of ${target}. It waits instead, so you can start the command yourself`,
        ...(dropped.length > 0
          ? [`Init containers: ${dropped.join(", ")}`]
          : []),
        ...(isRecord(metadata.labels)
          ? [
              "Labels, so Services, controllers and NetworkPolicies that select the pod by label do not apply to the copy",
            ]
          : []),
        ...(isRecord(metadata.annotations) ? ["Annotations"] : []),
        ...(list(metadata.ownerReferences).length > 0
          ? ["Owner references"]
          : []),
        ...(has(PROBES) ? ["Liveness, readiness and startup probes"] : []),
        ...(emptied.length > 0
          ? [
              `The values of ${emptied.join(", ")}, which are read from labels or annotations`,
            ]
          : []),
      ],
    },
    {
      title: "Kept in the copy",
      items: [
        "Images, permissions, resource requests and environment variables",
        `ServiceAccount ${security?.serviceAccount ?? "default"}`,
        ...(security && security.secrets.length > 0
          ? [`Secrets: ${security.secrets.map(({ name }) => name).join(", ")}`]
          : []),
        ...(volumes.length > 0
          ? [`Volumes: ${names(volumes).join(", ")}`]
          : []),
        ...(priority
          ? [
              `Priority class ${priority}, which can evict pods with a lower priority`,
            ]
          : []),
      ],
    },
    {
      title: "Storage shared with the original pod",
      items: shared.map(
        (volume) =>
          `${volumeText(volume)}. What you change in the copy changes there too`,
      ),
    },
    {
      title: "Created empty for the copy",
      items: fresh.map(({ name }) => `Volume ${text(name)}`),
    },
    {
      title: "Containers that start with their own command",
      items: [...names(inits).map((init) => `${init} (init)`), ...others],
    },
    {
      title: "Uses the network of the node",
      items: [
        ...(spec.hostNetwork === true ? ["hostNetwork is true"] : []),
        ...hostPorts.map(
          (port) =>
            `Host port ${port}. The copy cannot run on a node where the port is taken, such as the node of the original pod`,
        ),
      ],
    },
    {
      title: "Time limit",
      items: [
        `The copy stops after ${TEMPORARY_POD_SECONDS / 3600} hours. It stays in the cluster until it is deleted`,
      ],
    },
  ]
  return {
    manifest,
    initContainers,
    facts: facts.filter(({ items }) => items.length > 0),
  }
}
