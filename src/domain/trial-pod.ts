// The body and pre-creation list for trying the Deployment template being edited as a single Pod.
import {
  COPIED_VOLUMES,
  type CopyFacts,
  FRESH_VOLUMES,
  names,
  volumeText,
  without,
} from "@/domain/debug-copy"
import { isRecord, list, record, text } from "@/domain/json"
import { podSecurityOf } from "@/domain/pod-security"
import { TEMPORARY_LABEL, TEMPORARY_POD_SECONDS } from "@/domain/temporary-pod"

export interface TrialPod {
  manifest: Record<string, unknown>
  // Names of containers whose logs are read, ordinary containers then init containers.
  containers: string[]
  facts: CopyFacts[]
}

// null if the template has no containers.
export function trialPodOf(
  deployment: unknown,
  { name, namespace }: { name: string; namespace: string },
): TrialPod | null {
  const template = record(record(record(deployment).spec).template)
  const metadata = record(template.metadata)
  const spec = record(template.spec)
  const containers = names(spec.containers)
  if (containers.length === 0) return null
  const annotations = record(metadata.annotations)
  const labels = Object.keys(record(metadata.labels))
  const manifest = {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name,
      namespace,
      // Keeping even one original label would make a Service or ReplicaSet adopt this Pod.
      labels: { [TEMPORARY_LABEL]: "trial" },
      ...(Object.keys(annotations).length > 0 && { annotations }),
    },
    spec: {
      ...without(spec, ["nodeName"]),
      activeDeadlineSeconds: TEMPORARY_POD_SECONDS,
    },
  }
  const security = podSecurityOf(manifest)
  const volumes = list(spec.volumes).filter(isRecord)
  const shared = volumes.filter(
    (volume) =>
      ![...COPIED_VOLUMES, ...FRESH_VOLUMES].some((key) => key in volume),
  )
  const facts: CopyFacts[] = [
    {
      title: "Removed from the trial pod",
      items: [
        ...(labels.length > 0
          ? [
              `Labels: ${labels.join(", ")}. Services and ReplicaSets do not pick the pod up`,
            ]
          : []),
        ...(text(spec.nodeName) ? [`Node name ${text(spec.nodeName)}`] : []),
      ],
    },
    {
      title: "Kept in the trial pod",
      items: [
        "Images, commands, probes, permissions, resource requests and environment variables",
        `ServiceAccount ${security?.serviceAccount ?? "default"}`,
        ...(security && security.secrets.length > 0
          ? [`Secrets: ${security.secrets.map(({ name }) => name).join(", ")}`]
          : []),
        ...(volumes.length > 0
          ? [`Volumes: ${names(volumes).join(", ")}`]
          : []),
        ...(Object.keys(annotations).length > 0 ? ["Annotations"] : []),
      ],
    },
    {
      title: "Storage shared with the running pods",
      items: shared.map(
        (volume) =>
          `${volumeText(volume)}. What the trial pod changes there stays`,
      ),
    },
    {
      title: "Time limit",
      items: [
        `The trial pod stops after ${TEMPORARY_POD_SECONDS / 3600} hours. It stays in the cluster until it is deleted`,
      ],
    },
  ]
  return {
    manifest,
    containers: [...containers, ...names(spec.initContainers)],
    facts: facts.filter(({ items }) => items.length > 0),
  }
}
