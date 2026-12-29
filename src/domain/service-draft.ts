// The body of a Service built from a workload. It is created when the user presses Create on the
// create screen.
import { type CreateStart, UNSAVED } from "@/domain/create-start"
import { isRecord, list, record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import { labelsOf, podPortsOf } from "@/domain/service-ports"
import type { PodGroup } from "@/domain/service-workloads"

// Workloads a Service can be made for.
export const canExpose = (group: string, kind: string): boolean =>
  group === "apps" && ["Deployment", "StatefulSet", "ReplicaSet"].includes(kind)

const selectorOf = (object: unknown) =>
  record(record(record(object).spec).selector)

export const serviceSelector = (object: unknown): Record<string, string> =>
  labelsOf(selectorOf(object).matchLabels)

// Why a Service cannot be made. null if it can.
export function serviceBlocker(object: unknown): string | null {
  // A Deployment's ReplicaSet selects by per-revision pod-template-hash. The next update would
  // leave no destination Pods.
  const owner = controllerOf(object)
  if (record(object).kind === "ReplicaSet" && owner)
    return `${owner.kind} ${owner.name} manages this replicaset. Create the service from it, because this selector stops matching at the next update.`
  if (list(selectorOf(object).matchExpressions).length > 0)
    return "This workload selects pods with matchExpressions. A Service selector supports only exact labels."
  return Object.keys(serviceSelector(object)).length === 0
    ? "This workload has no labels in its selector"
    : null
}

// The result of checking the owners of Pods matching the same selector.
export type SelectorMatches =
  // self is this workload's uid.
  | { groups: readonly PodGroup[]; self: string; truncated: boolean }
  | { error: string }

// Whether usable as a Service name (RFC 1035 label).
const isServiceName = (name: string) =>
  /^[a-z]([-a-z0-9]{0,61}[a-z0-9])?$/.test(name)

// Declared TCP ports. Equal numbers are merged, and with two or more, names the API server requires
// are given. Names may repeat within a Pod but are rejected within a Service, so clashing names are
// not used.
function draftPorts(pod: unknown) {
  const declared = podPortsOf(pod).filter(
    ({ port, protocol }, at, all) =>
      protocol === "TCP" &&
      all.findIndex(
        (other) => other.port === port && other.protocol === protocol,
      ) === at,
  )
  return declared.map(({ name, port }) => {
    const taken = declared.filter((other) => other.name === name).length > 1
    const own = name && !taken ? name : declared.length > 1 ? `tcp-${port}` : ""
    return { ...(own ? { name: own } : {}), port, targetPort: port }
  })
}

export function startService(
  object: unknown,
  matches: SelectorMatches,
  unsaved: boolean,
): CreateStart {
  const { metadata, spec, kind } = record(object)
  const { name, namespace } = record(metadata)
  const { serviceName, template } = record(spec)
  const pod = isRecord(template) ? template : {}
  const ports = draftPorts(pod)
  const others = podPortsOf(pod).filter(({ protocol }) => protocol !== "TCP")
  const governing = kind === "StatefulSet" ? text(serviceName) : ""
  const wanted =
    governing !== "" && governing === name ? `${name}-client` : text(name)
  const usable = isServiceName(wanted)
  return {
    manifest: {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: usable ? wanted : "", namespace },
      spec: { selector: serviceSelector(object), ports },
    },
    removed: [],
    notes: [
      ...(usable
        ? []
        : [
            `"${wanted}" cannot be used as the name of a Service. Write another name.`,
          ]),
      ...(ports.length === 0
        ? [
            "The pod template declares no TCP ports. Add the ports that the containers listen on to spec.ports.",
          ]
        : []),
      ...(others.length > 0
        ? [
            `Not added because they are not TCP: ${others.map(({ port, protocol }) => `${port}/${protocol}`).join(", ")}.`,
          ]
        : []),
      ...(governing === ""
        ? []
        : [
            `This StatefulSet uses the Service "${governing}" (spec.serviceName) for the DNS names of its pods. This new Service does not replace it.`,
          ]),
      ...matchNotes(matches),
      ...(unsaved ? [UNSAVED] : []),
    ],
  }
}

function matchNotes(matches: SelectorMatches): string[] {
  if ("error" in matches)
    return [
      `Could not check whether pods of other workloads match this selector: ${matches.error}`,
    ]
  const others = matches.groups
    .filter(({ key }) => key !== matches.self)
    .map(({ target }) => `${target.kind} ${target.name}`)
  return [
    ...(others.length > 0
      ? [
          `This selector also matches pods that are not part of this workload: ${others.join(", ")}. The Service will send traffic to them too.`,
        ]
      : []),
    ...(matches.truncated
      ? [
          "Not all matching pods were read, so pods of other workloads may match too.",
        ]
      : []),
  ]
}
