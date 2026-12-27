// Differences between a Pod and the template that created it. What added them is shown only where
// the Pod keeps evidence.
import {
  type FieldChange,
  type FieldPath,
  fieldChanges,
  keyLabel,
} from "@/domain/field-changes"
import { isRecord, list, record, text } from "@/domain/json"
import { managersOf } from "@/domain/managed-fields"
import { valuePair } from "@/domain/manifest-review"
import { isSameQuantity } from "@/domain/quantity"
import {
  HIDDEN_CHANGED,
  HIDDEN_VALUE,
  hideSecretValues,
  isSecretName,
  isSecretText,
} from "@/domain/secret-values"

export interface TemplateChange {
  field: string
  // Template and Pod values. "Not set" if absent. Secret-looking values are masked.
  template: string
  pod: string
  source: string
}

export interface TemplateDiff {
  changes: TemplateChange[]
  // Things controllers, ServiceAccount and the scheduler always add.
  added: TemplateChange[]
}

export const UNKNOWN_SOURCE = "Source can't be determined"

// Extracts only the compared parts of template and Pod. ControllerRevision's $patch is not a
// template field.
const comparedOf = (value: unknown) => {
  const { metadata, spec } = record(value)
  const { labels, annotations } = record(metadata)
  return {
    metadata: { labels: record(labels), annotations: record(annotations) },
    spec: record(spec),
  }
}

const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (Array.isArray(value)
    ? value.length === 0
    : isRecord(value) && Object.values(value).every(isEmpty))

// Groups whose contents are shown one by one. If absent on one side, fieldChanges makes the whole
// group one change.
const isOpened = (path: FieldPath, value: unknown) =>
  Array.isArray(value) ||
  (isRecord(value) &&
    ["resources", "limits", "requests", "affinity", "nodeAffinity"].includes(
      String(path[path.length - 1]),
    ))

// Splits a group present on only one side into its items.
function opened(change: FieldChange): FieldChange[] {
  const { label, path, before, after, others } = change
  const only =
    before === undefined ? after : after === undefined ? before : null
  if (only === null || !isOpened(path, only)) return [change]
  const inside = (value: unknown, key: string | number) =>
    record(value)[key] ?? list(value)[Number(key)]
  const keys: (string | number)[] = Array.isArray(only)
    ? only.map((_, at) => at)
    : Object.keys(record(only))
  return keys.flatMap((key) => {
    const name =
      typeof key === "number" ? text(record(inside(only, key)).name) : ""
    return opened({
      label:
        typeof key === "number"
          ? `${label}[${name || key}]`
          : keyLabel(label, key),
      path: [...path, key],
      before: before === undefined ? undefined : inside(before, key),
      after: after === undefined ? undefined : inside(after, key),
      others: others.map((other) => inside(other, key)),
    })
  })
}

const same = (a: unknown, b: unknown) => fieldChanges(a, b).length === 0

// Tolerations, whose order is meaningless, are compared as a set (if an added one is at the start,
// index matching makes all look different).
function tolerationChanges(before: unknown, after: unknown): FieldChange[] {
  const only = (from: unknown, other: unknown) =>
    list(from).flatMap((value, at) =>
      list(other).some((entry) => same(entry, value)) ? [] : [{ value, at }],
    )
  const change = (at: number, before: unknown, after: unknown) => ({
    label: `spec.tolerations[${at}]`,
    path: ["spec", "tolerations", at],
    before,
    after,
    others: [before, after],
  })
  return [
    ...only(before, after).map(({ value, at }) => change(at, value, undefined)),
    ...only(after, before).map(({ value, at }) => change(at, undefined, value)),
  ]
}

const without = ({ spec, ...rest }: ReturnType<typeof comparedOf>) => {
  const { tolerations: _, ephemeralContainers: __, ...kept } = spec
  return { ...rest, spec: kept }
}

// Labels and annotations controllers add, per owner kind.
const CONTROLLER_KEYS: Record<string, readonly string[]> = {
  StatefulSet: [
    "apps.kubernetes.io/pod-index",
    "controller-revision-hash",
    "statefulset.kubernetes.io/pod-name",
  ],
  DaemonSet: ["controller-revision-hash", "pod-template-generation"],
  ReplicaSet: ["pod-template-hash"],
  Job: [
    "batch.kubernetes.io/controller-uid",
    "batch.kubernetes.io/job-completion-index",
    "batch.kubernetes.io/job-name",
    "controller-uid",
    "job-name",
  ],
}

const TOKEN = "kube-api-access-"

const REQUIRED_TERMS = [
  "spec",
  "affinity",
  "nodeAffinity",
  "requiredDuringSchedulingIgnoredDuringExecution",
]

// The DaemonSet controller replaces all required Node conditions with one on the destination Node
// name (metadata.name). Conditions removed by the replacement also count as the controller's. If a
// condition with a different value remains, someone else added it.
function isDaemonNode(
  { path, after }: FieldChange,
  pod: Record<string, unknown>,
): boolean {
  if (!REQUIRED_TERMS.every((segment, at) => path[at] === segment)) return false
  const { affinity } = record(pod.spec)
  const required = record(record(affinity).nodeAffinity)[REQUIRED_TERMS[3]]
  const isPlaced = list(record(required).nodeSelectorTerms).some((term) =>
    list(record(term).matchFields).some(
      (field) => record(field).key === "metadata.name",
    ),
  )
  return (
    isPlaced &&
    (after === undefined ||
      path.includes("matchFields") ||
      JSON.stringify(after).includes('"metadata.name"'))
  )
}

// Whether Kubernetes always adds it to every Pod.
function isByKubernetes(
  change: FieldChange,
  pod: Record<string, unknown>,
  templateSpec: Record<string, unknown>,
  owner: string,
): boolean {
  const { path, before, after } = change
  const [top, key, item] = path
  const last = path[path.length - 1]
  if (top === "metadata")
    return (
      before === undefined &&
      ((CONTROLLER_KEYS[owner]?.includes(String(last)) ?? false) ||
        // A copy of the Node's zone and region.
        (key === "labels" &&
          /^topology\.kubernetes\.io\/(zone|region)$/.test(String(last))))
    )
  if (key === "affinity")
    return owner === "DaemonSet" && isDaemonNode(change, pod)
  if (before !== undefined) return false
  const value = record(after)
  switch (key) {
    case "nodeName":
    case "priority":
    case "preemptionPolicy":
    case "enableServiceLinks":
      return true
    case "serviceAccount":
    case "serviceAccountName":
      return after === "default"
    case "hostname":
      return owner === "StatefulSet" || owner === "Job"
    case "subdomain":
      return owner === "StatefulSet"
    case "volumes":
      return (
        text(value.name).startsWith(TOKEN) ||
        (owner === "StatefulSet" &&
          text(record(value.persistentVolumeClaim).claimName) ===
            `${text(value.name)}-${text(record(pod.metadata).name)}`)
      )
    case "tolerations":
      return (
        value.effect !== undefined &&
        text(value.key).startsWith("node.kubernetes.io/") &&
        (owner === "DaemonSet" ||
          (value.tolerationSeconds === 300 &&
            ["not-ready", "unreachable"].includes(
              text(value.key).slice("node.kubernetes.io/".length),
            )))
      )
    case "containers":
    case "initContainers": {
      if (path[3] === "volumeMounts") return text(value.name).startsWith(TOKEN)
      if (path[3] === "env")
        return owner === "Job" && value.name === "JOB_COMPLETION_INDEX"
      const own = record(list(record(pod.spec)[key])[Number(item)])
      // For Pods using the host network, hostPort gets the same value as containerPort.
      if (path[3] === "ports")
        return (
          last === "hostPort" &&
          record(pod.spec).hostNetwork === true &&
          after === record(list(own.ports)[Number(path[4])]).containerPort
        )
      // Without requests written, they get the same values as limits. In a Pod where only limits
      // were changed after creation, they equal the template limits.
      if (path[3] !== "resources" || path[4] !== "requests") return false
      const written = list(templateSpec[key]).find(
        (container) => record(container).name === own.name,
      )
      return [written, own].some((container) =>
        isSameQuantity(
          after,
          record(record(record(container).resources).limits)[String(last)],
        ),
      )
    }
  }
  return false
}

const LIMIT_RANGE = "LimitRange"
const LIMIT_RANGER = "kubernetes.io/limit-ranger"

// Fields LimitRange filled. Read from the annotation text (cpu, memory request for container app).
function limitRanged(pod: Record<string, unknown>) {
  const note = text(record(record(pod.metadata).annotations)[LIMIT_RANGER])
  const found = new Set<string>()
  for (const [, names, kind, container] of note.matchAll(
    /([\w./, -]+?) (request|limit) for (?:init )?container ([\w.-]+)/g,
  ))
    for (const name of names.split(","))
      found.add(`${container}/${kind}s/${name.trim()}`)
  return found
}

// Origin decided from evidence in the Pod. UNKNOWN_SOURCE if undecidable.
function sourceOf(
  { path, after }: FieldChange,
  pod: Record<string, unknown>,
  limited: ReadonlySet<string>,
  pullSecrets: readonly string[],
): string {
  // Who wrote a removed field is not kept in the Pod.
  if (after === undefined) return UNKNOWN_SOURCE
  const [, key, item, part, group, name] = path
  if (key === "annotations" && item === LIMIT_RANGER) return LIMIT_RANGE
  const container = text(
    record(list(record(pod.spec)[String(key)])[Number(item)]).name,
  )
  const managers = managersOf(pod, path)
  const resized = managers.find(({ subresource }) => subresource === "resize")
  if (part === "resources" && resized) return `Resize (${resized.manager})`
  if (part === "resources" && limited.has(`${container}/${group}/${name}`))
    return LIMIT_RANGE
  if (
    key === "imagePullSecrets" &&
    pullSecrets.includes(text(record(after).name))
  )
    return "ServiceAccount"
  // Fields a webhook adds within the create request count as the creator's, so they cannot be
  // distinguished.
  const creators = managersOf(pod, ["metadata", "ownerReferences"])
  const names = [...new Set(managers.map(({ manager }) => manager))]
  return creators.length > 0 &&
    names.length > 0 &&
    !names.some((name) => creators.some(({ manager }) => manager === name))
    ? `Written later by ${names.join(", ")}`
    : UNKNOWN_SOURCE
}

const hidesKey = (path: FieldPath, value: unknown) =>
  path[0] === "metadata" &&
  typeof value === "string" &&
  value !== "" &&
  (isSecretName(String(path[path.length - 1])) || isSecretText(value))

// template is the owner's template, owner the owner kind, account the Pod's ServiceAccount (null if
// unreadable).
export function templateDiffOf(
  pod: unknown,
  template: unknown,
  owner: string,
  account: unknown,
): TemplateDiff {
  const from = comparedOf(template)
  const to = comparedOf(pod)
  const [shownFrom, shownTo] = hideSecretValues(without(from), without(to))
  const live = record(pod)
  const limited = limitRanged(live)
  const pullSecrets = list(record(account).imagePullSecrets).map((secret) =>
    text(record(secret).name),
  )
  const found = [
    ...fieldChanges(without(from), without(to), shownFrom, shownTo),
    ...tolerationChanges(from.spec.tolerations, to.spec.tolerations),
  ]
    .flatMap(opened)
    .filter(
      ({ path, before, after }) =>
        !(isEmpty(before) && isEmpty(after)) &&
        !(path[3] === "resources" && isSameQuantity(before, after)),
    )
  const lines = found.map((change) => {
    const source = sourceOf(change, live, limited, pullSecrets)
    // Even if requests equal limits, if LimitRange or Resize is known to have set them, show that.
    const required =
      source !== LIMIT_RANGE &&
      !source.startsWith("Resize") &&
      isByKubernetes(change, live, from.spec, owner)
    return { required, line: lineOf(change, required ? "Kubernetes" : source) }
  })
  return {
    changes: [
      ...lines.flatMap(({ required, line }) => (required ? [] : [line])),
      ...list(record(live.spec).ephemeralContainers).map((container) => ({
        field: `spec.ephemeralContainers[${text(record(container).name)}]`,
        template: NOT_SET,
        pod: text(record(container).image),
        source: "Debug",
      })),
    ],
    added: lines.flatMap(({ required, line }) => (required ? [line] : [])),
  }
}

function lineOf(change: FieldChange, source: string): TemplateChange {
  const { path, before, after, others } = change
  const [was, is] =
    hidesKey(path, before) || hidesKey(path, after)
      ? [HIDDEN_VALUE, before === undefined ? HIDDEN_VALUE : HIDDEN_CHANGED]
      : valuePair(brief(others[0]), brief(others[1]))
  return {
    field: change.label,
    template: before === undefined ? NOT_SET : was,
    pod: after === undefined ? NOT_SET : is,
    source,
  }
}

export const NOT_SET = "Not set"

// For list elements, show a distinguishing value rather than the number of fields.
function brief(value: unknown): unknown {
  if (!isRecord(value)) return value
  const { effect, key } = value
  if (effect || value.operator)
    return `${text(key) || "any key"}${value.value ? `=${value.value}` : ""}${effect ? `:${effect}` : ""}`
  const names =
    Object.keys(value).length === 1 ? ["name"] : ["value", "image", "mountPath"]
  return (
    names
      .map((name) => value[name])
      .find((found) => typeof found === "string") ?? value
  )
}
