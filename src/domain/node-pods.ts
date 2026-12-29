// The fields of Pods on a Node needed to drain it, and sentences of the facts that follow from
// them.
import { EVICTION_POD_FIELDS } from "@/domain/eviction"
import { formatElapsed } from "@/domain/format"
import { record, text, texts } from "@/domain/json"
import { startedAt } from "@/domain/namespace-remains"
import { controllerOf } from "@/domain/owners"

export const NODE_POD_FIELDS: readonly string[] = [
  ...EVICTION_POD_FIELDS,
  "metadata/ownerReferences",
  "metadata/finalizers",
  "metadata/deletionGracePeriodSeconds",
  "metadata/annotations/kubernetes.io~1config.mirror",
  "spec/nodeName",
  "spec/nodeSelector",
  "spec/affinity/nodeAffinity",
  "spec/tolerations",
  "spec/volumes/name",
  "spec/volumes/persistentVolumeClaim",
  "spec/volumes/ephemeral",
  "spec/volumes/emptyDir",
]

export const onNode = (name: string) => `spec.nodeName=${name}`

export const isDaemonPod = (pod: unknown): boolean => {
  const controller = controllerOf(pod)
  return controller?.group === "apps" && controller.kind === "DaemonSet"
}

// A mirror of a Pod the kubelet runs from a file on the Node. Deleting it from the API does not
// stop it.
export const isMirrorPod = (pod: unknown): boolean =>
  text(
    record(record(record(pod).metadata).annotations)[
      "kubernetes.io/config.mirror"
    ],
  ) !== ""

// Pods that remain after draining the Node.
export const staysOnNode = (pod: unknown): boolean =>
  isDaemonPod(pod) || isMirrorPod(pod)

// Whether it is terminating and not yet past the grace deadline. deletionTimestamp is the deadline:
// the time deletion was requested plus the grace period.
export const inGrace = (pod: unknown, now: number): boolean =>
  Date.parse(text(record(record(pod).metadata).deletionTimestamp)) > now

// The time since deletion started, the grace period and remaining finalizers. Empty if not
// terminating.
export function terminatingFacts(pod: unknown, now: number): string[] {
  const metadata = record(record(pod).metadata)
  const since = startedAt(metadata)
  if (since === null) return []
  const grace = Number(metadata.deletionGracePeriodSeconds) || 0
  const finalizers = texts(metadata.finalizers)
  return [
    `Terminating for ${formatElapsed(Math.max(0, now - since))}, with a grace period of ${formatElapsed(grace * 1000)}`,
    ...(finalizers.length > 0
      ? [`Finalizers left: ${finalizers.join(", ")}`]
      : []),
  ]
}
