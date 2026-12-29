// Evaluates Pod conditions (taints, nodeSelector, required node affinity, cordon) per Node. These
// are not all the scheduler's conditions, so having no unmet condition does not mean it will be
// placed.
import { list, record, text } from "@/domain/json"
import { labelOf } from "@/domain/network-policy"
import {
  checkNodeTerms,
  nodeTermsOf,
  type PlacedNode,
} from "@/domain/node-selector"

export interface Unmet {
  kind: "nodeName" | "cordoned" | "taint" | "selector" | "affinity"
  text: string
  // Whether an already running DaemonSet Pod would also be removed by this condition. It stays
  // under a NoSchedule taint and cordon.
  evicts: boolean
}

// unmet is conditions found unmet, unknown is undecidable conditions.
export interface NodeFit {
  unmet: Unmet[]
  unknown: string[]
}

export const NODE_FIT_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/labels",
  "spec/taints",
  "spec/unschedulable",
]

const UNSCHEDULABLE = "node.kubernetes.io/unschedulable"

export const isCordoned = (node: unknown): boolean =>
  record(record(node).spec).unschedulable === true

interface Taint {
  key: string
  value: string
  effect: string
}

export const taintText = ({ key, value, effect }: Taint) =>
  `${key}${value ? `=${value}` : ""}:${effect}`

// Taints that keep the Pod from being placed. The unschedulable taint put on a cordoned Node is
// excluded, since it is handled as cordon.
export function blockingTaints(node: unknown): Taint[] {
  const cordoned = isCordoned(node)
  return list(record(record(node).spec).taints)
    .map(record)
    .map(({ key, value, effect }) => ({
      key: text(key),
      value: text(value),
      effect: text(effect),
    }))
    .filter(
      ({ key, effect }) =>
        (effect === "NoSchedule" || effect === "NoExecute") &&
        !(cordoned && key === UNSCHEDULABLE),
    )
}

// Whether the taint is tolerated. null means undecidable because of an unknown operator. Lt and Gt
// are treated like unknown operators, since whether they work depends on cluster settings.
function tolerates(
  tolerations: readonly unknown[],
  taint: Taint,
): boolean | null {
  let unknown = false
  for (const toleration of tolerations) {
    const { key, operator, value, effect } = record(toleration)
    if (text(effect) && effect !== taint.effect) continue
    if (text(key) && key !== taint.key) continue
    const how = text(operator)
    if (how === "Exists") return true
    if (how === "" || how === "Equal") {
      if (text(value) === taint.value) return true
    } else unknown = true
  }
  return unknown ? null : false
}

const requiredOf = (podSpec: unknown): unknown =>
  record(record(record(podSpec).affinity).nodeAffinity)
    .requiredDuringSchedulingIgnoredDuringExecution ?? null

// The Node name that matchFields of the required node affinity points to. The DaemonSet controller
// writes it as the destination of the Pods it creates.
export function targetNodeOf(podSpec: unknown): string {
  for (const { fields } of nodeTermsOf(requiredOf(podSpec)))
    for (const { key, operator, values } of fields)
      if (key === "metadata.name" && operator === "In" && values.length === 1)
        return values[0]
  return ""
}

function affinityFit(
  required: unknown,
  node: PlacedNode,
): { fits: boolean | null; text: string } {
  const failed: string[] = []
  const unknown: string[] = []
  for (const checked of checkNodeTerms(required, node)) {
    const textsOf = (fits: boolean | null) =>
      checked
        .filter((entry) => entry.fits === fits)
        .map(({ text }) => text)
        .join(" and ")
    if (checked.length === 0) failed.push("a term without conditions")
    else if (checked.every(({ fits }) => fits === true))
      return { fits: true, text: "" }
    else if (checked.some(({ fits }) => fits === false))
      failed.push(textsOf(false))
    else unknown.push(textsOf(null))
  }
  return unknown.length > 0
    ? {
        fits: null,
        text: `Can't evaluate node affinity ${unknown.join(", or ")}`,
      }
    : {
        fits: false,
        text: `Node affinity is not met: ${failed.join(", or ") || "it has no terms"}`,
      }
}

export function nodeFit(
  podSpec: unknown,
  node: unknown,
  tolerations: readonly unknown[] = list(record(podSpec).tolerations),
): NodeFit {
  const unmet: Unmet[] = []
  const unknown: string[] = []
  const metadata = record(record(node).metadata)
  const name = text(metadata.name)
  const labels = record(metadata.labels) as Record<string, string>
  const spec = record(podSpec)

  const wanted = text(spec.nodeName)
  if (wanted && wanted !== name)
    unmet.push({
      kind: "nodeName",
      text: `nodeName is ${wanted}`,
      evicts: true,
    })

  if (isCordoned(node)) {
    const tolerated = tolerates(tolerations, {
      key: UNSCHEDULABLE,
      value: "",
      effect: "NoSchedule",
    })
    if (tolerated === null)
      unknown.push("Can't evaluate whether the cordon is tolerated")
    else if (!tolerated)
      unmet.push({ kind: "cordoned", text: "Node is cordoned", evicts: false })
  }
  for (const taint of blockingTaints(node)) {
    const tolerated = tolerates(tolerations, taint)
    if (tolerated === null)
      unknown.push(`Can't evaluate the toleration of taint ${taintText(taint)}`)
    else if (!tolerated)
      unmet.push({
        kind: "taint",
        text: `Taint ${taintText(taint)} is not tolerated`,
        evicts: taint.effect === "NoExecute",
      })
  }

  for (const [key, value] of Object.entries(record(spec.nodeSelector))) {
    const has = labelOf(labels, key)
    if (has !== value)
      unmet.push({
        kind: "selector",
        text: `Node selector ${key}=${text(value)} is not met: ${has === undefined ? "the label is not set" : `the label is ${has || "empty"}`}`,
        evicts: true,
      })
  }

  const required = requiredOf(podSpec)
  if (required !== null) {
    const affinity = affinityFit(required, { name, labels })
    if (affinity.fits === null) unknown.push(affinity.text)
    else if (!affinity.fits)
      unmet.push({ kind: "affinity", text: affinity.text, evicts: true })
  }
  return { unmet, unknown }
}

// Adds to the template tolerations those the DaemonSet controller adds to the Pods it creates.
export function daemonTolerations(podSpec: unknown): unknown[] {
  const { tolerations, hostNetwork } = record(podSpec)
  const added = (name: string, effect: string) => ({
    key: `node.kubernetes.io/${name}`,
    operator: "Exists",
    effect,
  })
  return [
    ...list(tolerations),
    added("not-ready", "NoExecute"),
    added("unreachable", "NoExecute"),
    added("disk-pressure", "NoSchedule"),
    added("memory-pressure", "NoSchedule"),
    added("pid-pressure", "NoSchedule"),
    added("unschedulable", "NoSchedule"),
    ...(hostNetwork === true
      ? [added("network-unavailable", "NoSchedule")]
      : []),
  ]
}
