// Labels whose values differ among Pods of the same owner (such as role=primary written by
// operators). The meaning of values is not guessed.
import { record } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import { isFinishedPod } from "@/domain/pod-removal"
import type { Listed } from "@/domain/read-note"
import { labelsOf } from "@/domain/service-ports"
import { GENERATED_LABELS } from "@/domain/service-workloads"
import type { WorkloadPod } from "@/domain/workload-pods"

// Besides index, name and version, labels copied from the Node it is placed on are excluded too
// (added to Pods by default since Kubernetes 1.35).
const IGNORED: readonly string[] = [
  ...GENERATED_LABELS,
  "topology.kubernetes.io/zone",
  "topology.kubernetes.io/region",
]

const metadataOf = (pod: unknown) => record(record(pod).metadata)
const podLabels = (pod: unknown) => labelsOf(metadataOf(pod).labels)

// Label keys with two or more distinct values. Not having the label counts as one of the values.
function differingKeys(labels: readonly Record<string, string>[]): string[] {
  const keys = new Set(labels.flatMap((entry) => Object.keys(entry)))
  return [...keys]
    .filter(
      (key) =>
        !IGNORED.includes(key) &&
        labels.some((entry) => entry[key] !== labels[0][key]),
    )
    .sort()
}

const labelText = (key: string, value: string | undefined) =>
  value === undefined ? `${key} not set` : `${key}=${value}`

// The per-Pod sentence of differing labels shown in a table column. key is the row key. Null if
// there is no difference. If there are Pods whose owner could be confirmed, only those are
// compared.
export function labelColumn(
  pods: readonly WorkloadPod[],
): Map<string, string> | null {
  const running = pods.filter(({ finished }) => !finished)
  const owned = running.filter(({ owned }) => owned)
  const compared = (owned.length > 0 ? owned : running).map(
    ({ row }) => [row.key, podLabels(row.object)] as const,
  )
  const keys = differingKeys(compared.map(([, labels]) => labels))
  return keys.length === 0
    ? null
    : new Map(
        compared.map(([key, labels]) => [
          key,
          keys.map((name) => labelText(name, labels[name])).join(", "),
        ]),
      )
}

// Number of other Pods' values listed.
const VALUES = 3

// A sentence listing this Pod's value and other Pods' values. keys are the labels with differing
// values.
function differenceText(
  keys: readonly string[],
  labels: Record<string, string>,
  rest: readonly Record<string, string>[],
): string {
  return keys
    .map((key) => {
      const values = [
        ...new Set(rest.map((entry) => entry[key] ?? "not set")),
      ].sort()
      // Keys that differ only among other Pods are shown too, since they help identify this Pod's
      // value.
      const shown =
        values.length > VALUES
          ? `${values.slice(0, VALUES).join(", ")}, and ${values.length - VALUES} more`
          : values.join(", ")
      return `${labelText(key, labels[key])} (other pods: ${shown})`
    })
    .join(", ")
}

// The sentence of labels differing between the Pod being deleted (pod) and other Pods of the same
// owner. Null if there is no difference or no owner. Labels can move, so pod's values also come
// from the list (pods) read at the time of asking.
export function labelDifferenceNote(
  pod: unknown,
  { items, error, truncated }: Listed,
): string | null {
  const owner = controllerOf(pod)
  if (!owner) return null
  const unknown = (reason: string) =>
    `Could not check how this pod's labels differ from the other pods${reason && `: ${reason}`}.`
  if (items === null) return unknown(error)
  const { uid } = metadataOf(pod)
  const own = items.find((entry) => metadataOf(entry).uid === uid)
  if (!own)
    return unknown(truncated ? "there are too many pods" : "it was not found")
  const others = items.filter(
    (entry) =>
      entry !== own &&
      controllerOf(entry)?.uid === owner.uid &&
      !isFinishedPod(entry),
  )
  const labels = podLabels(own)
  const rest = others.map(podLabels)
  const keys = differingKeys([labels, ...rest])
  if (keys.length > 0) return `Label ${differenceText(keys, labels, rest)}.`
  return truncated ? unknown("there are too many pods") : null
}

// Number of Pods whose differing labels are written when deleting in bulk.
const PODS = 5

// Per Pod deleted in bulk (removed), the sentence of labels differing from other Pods of the same
// owner. Each owner is compared only once, and sentences are built only for those shown (thousands
// of Pods of one owner can be selected).
export function labelDifferenceNotes(
  removed: readonly unknown[],
  { items, truncated }: Pick<Listed, "items" | "truncated">,
): string[] {
  const groups = new Map<string, unknown[]>()
  for (const pod of items ?? []) {
    const owner = controllerOf(pod)
    if (!owner || isFinishedPod(pod)) continue
    const group = groups.get(owner.uid)
    if (group) group.push(pod)
    else groups.set(owner.uid, [pod])
  }
  const keysOf = new Map(
    [...groups].map(([uid, group]) => [
      uid,
      differingKeys(group.map(podLabels)),
    ]),
  )
  const running = removed.flatMap((pod) => {
    const owner = controllerOf(pod)
    return owner && !isFinishedPod(pod)
      ? [{ pod, uid: owner.uid, keys: keysOf.get(owner.uid) ?? [] }]
      : []
  })
  const different = running.filter(({ keys }) => keys.length > 0)
  const several =
    new Set(removed.map((pod) => metadataOf(pod).namespace)).size > 1
  const rest = different.length - PODS
  return [
    ...different.slice(0, PODS).map(({ pod, uid, keys }) => {
      const { name, namespace, uid: own } = metadataOf(pod)
      const others = (groups.get(uid) ?? [])
        .filter((entry) => metadataOf(entry).uid !== own)
        .map(podLabels)
      return `${several ? `${namespace}/` : ""}${name}: label ${differenceText(keys, podLabels(pod), others)}.`
    }),
    ...(rest > 0
      ? [
          `${rest === 1 ? "1 more selected pod has labels that differ" : `${rest} more selected pods have labels that differ`} from the other pods of the same owner.`,
        ]
      : []),
    ...(truncated && different.length < running.length
      ? [
          "Could not check how the labels of all selected pods differ from the other pods: there are too many pods.",
        ]
      : []),
  ]
}
