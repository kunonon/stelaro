import type { ClusterMapData, ClusterMapModel } from "@/domain/cluster-map"
import type { Forecast } from "@/domain/forecast"
import { isRecord, list, record, text } from "@/domain/json"
import { prepareUpdate } from "@/domain/manifest"
import {
  isCidr,
  matchesSelector,
  type PolicySource,
  withPolicies,
} from "@/domain/network-policy"
import { plural } from "@/domain/plural"
import { diffForecasts, policyDiff } from "@/domain/policy-diff"

// How traffic changes if the NetworkPolicy being written is saved. Wrongly reading as "no change"
// is the worst, so when the body has errors, cannot be fully read or saving is known to fail, the
// reason is shown instead of a difference.

// Whether the body is one to evaluate.
export const isNetworkPolicy = (manifest: unknown): boolean => {
  const { apiVersion, kind } = record(manifest)
  return apiVersion === "networking.k8s.io/v1" && kind === "NetworkPolicy"
}

const given = (value: unknown) => value !== undefined && value !== null

// If there are fields beyond the allowed ones, their location.
function unknownFields(
  value: Record<string, unknown>,
  allowed: string[],
  at: string,
): string[] {
  return Object.keys(value)
    .filter((key) => !allowed.includes(key))
    .map((key) => `${at}.${key} is not a field of a NetworkPolicy`)
}

const OPERATORS = ["In", "NotIn", "Exists", "DoesNotExist"]

function selectorProblems(value: unknown, at: string): string[] {
  if (!given(value)) return []
  if (!isRecord(value)) return [`${at} must be a mapping`]
  const { matchLabels, matchExpressions } = value
  return [
    ...unknownFields(value, ["matchLabels", "matchExpressions"], at),
    ...(given(matchLabels) &&
    !(
      isRecord(matchLabels) &&
      Object.values(matchLabels).every((entry) => typeof entry === "string")
    )
      ? [`${at}.matchLabels must map label keys to text values`]
      : []),
    ...(given(matchExpressions) && !Array.isArray(matchExpressions)
      ? [`${at}.matchExpressions must be a list`]
      : []),
    ...list(matchExpressions).flatMap((expression, index) => {
      const place = `${at}.matchExpressions[${index}]`
      if (!isRecord(expression)) return [`${place} must be a mapping`]
      const { key, operator, values } = expression
      const count = list(values).length
      const known = OPERATORS.includes(text(operator))
      const takesValues = operator === "In" || operator === "NotIn"
      return [
        ...unknownFields(expression, ["key", "operator", "values"], place),
        ...(text(key) === "" ? [`${place}.key is required`] : []),
        ...(known
          ? []
          : [`${place}.operator must be one of ${OPERATORS.join(", ")}`]),
        ...(known && takesValues && count === 0
          ? [`${place}.values is required for ${operator}`]
          : []),
        ...(known && !takesValues && count > 0
          ? [`${place}.values must be empty for ${operator}`]
          : []),
        ...(list(values).some((entry) => typeof entry !== "string")
          ? [`${place}.values must be text`]
          : []),
      ]
    }),
  ]
}

// Forms like ::ffff:10.0.0.0/104 are not read by the evaluation but are not errors (treated as
// possibly matching any Pod).
const looksLikeCidr = (value: unknown) =>
  typeof value === "string" &&
  /^[0-9a-fA-F:.]+\/\d{1,3}$/.test(value) &&
  !value.includes("..") &&
  (isCidr(value) || (value.includes(":") && value.includes(".")))

function peerProblems(value: unknown, at: string): string[] {
  if (!isRecord(value)) return [`${at} must be a mapping`]
  const { ipBlock, namespaceSelector, podSelector } = value
  const selects = given(namespaceSelector) || given(podSelector)
  const block = record(ipBlock)
  return [
    ...unknownFields(
      value,
      ["ipBlock", "namespaceSelector", "podSelector"],
      at,
    ),
    ...(given(ipBlock) || selects ? [] : [`${at} must name a peer`]),
    ...(given(ipBlock) && selects
      ? [`${at} cannot have both ipBlock and a selector`]
      : []),
    ...(given(ipBlock)
      ? [
          ...unknownFields(block, ["cidr", "except"], `${at}.ipBlock`),
          ...(looksLikeCidr(block.cidr)
            ? []
            : [`${at}.ipBlock.cidr is not a valid CIDR`]),
          ...(given(block.except) && !Array.isArray(block.except)
            ? [`${at}.ipBlock.except must be a list`]
            : []),
          ...list(block.except).flatMap((entry, index) =>
            looksLikeCidr(entry)
              ? []
              : [`${at}.ipBlock.except[${index}] is not a valid CIDR`],
          ),
        ]
      : []),
    ...selectorProblems(namespaceSelector, `${at}.namespaceSelector`),
    ...selectorProblems(podSelector, `${at}.podSelector`),
  ]
}

const isPort = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 65535

function portProblems(value: unknown, at: string): string[] {
  if (!isRecord(value)) return [`${at} must be a mapping`]
  const { port, endPort, protocol } = value
  return [
    ...unknownFields(value, ["port", "endPort", "protocol"], at),
    ...(given(protocol) && !["TCP", "UDP", "SCTP"].includes(text(protocol))
      ? [`${at}.protocol must be TCP, UDP, or SCTP`]
      : []),
    ...(given(port) &&
    !isPort(port) &&
    !(typeof port === "string" && /[a-z]/.test(port))
      ? [`${at}.port must be a port name or a number from 1 to 65535`]
      : []),
    ...(given(endPort) && !(isPort(endPort) && isPort(port) && endPort >= port)
      ? [`${at}.endPort must be a number no less than a numeric port`]
      : []),
  ]
}

// Forms the API server should reject that would mislead evaluation. Not a check that finds every
// error.
export function policyProblems(spec: unknown): string[] {
  if (!given(spec)) return []
  if (!isRecord(spec)) return ["spec must be a mapping"]
  const rules = (value: unknown, peers: "from" | "to", at: string) =>
    given(value) && !Array.isArray(value)
      ? [`${at} must be a list`]
      : list(value).flatMap((rule, index) => {
          const place = `${at}[${index}]`
          if (!isRecord(rule)) return [`${place} must be a mapping`]
          const lists = [peers, "ports"].flatMap((key) =>
            given(rule[key]) && !Array.isArray(rule[key])
              ? [`${place}.${key} must be a list`]
              : [],
          )
          return [
            ...unknownFields(rule, [peers, "ports"], place),
            ...lists,
            ...list(rule[peers]).flatMap((peer, i) =>
              peerProblems(peer, `${place}.${peers}[${i}]`),
            ),
            ...list(rule.ports).flatMap((port, i) =>
              portProblems(port, `${place}.ports[${i}]`),
            ),
          ]
        })
  const { policyTypes } = spec
  return [
    ...unknownFields(
      spec,
      ["podSelector", "policyTypes", "ingress", "egress"],
      "spec",
    ),
    ...selectorProblems(spec.podSelector, "spec.podSelector"),
    ...(given(policyTypes) &&
    !(
      Array.isArray(policyTypes) &&
      policyTypes.every((type) => type === "Ingress" || type === "Egress")
    )
      ? ["spec.policyTypes must be a list of Ingress and Egress"]
      : []),
    ...rules(spec.ingress, "from", "spec.ingress"),
    ...rules(spec.egress, "to", "spec.egress"),
  ]
}

// Kinds that must be fully read to produce a difference.
const NEEDED = ["NetworkPolicy", "Namespace", "Pod"]

// Kinds not fully read and why.
export function previewGaps(
  data: ClusterMapData,
): { kind: string; reason: string }[] {
  return NEEDED.flatMap((kind) => {
    const failure = data.failed.find((entry) => entry.kind === kind)
    return failure
      ? [{ kind, reason: failure.reason }]
      : data.truncated.includes(kind) || (data.pending ?? []).includes(kind)
        ? [{ kind, reason: "only part of the list was read" }]
        : []
  })
}

// Pods of the policy's namespace. Read separately just to count selections when all Pods cannot be
// fully read.
export type NamespacePods =
  | { namespace: string; labels: Record<string, string>[] }
  | { namespace: string; error: string }

export interface PreviewReads {
  data: ClusterMapData
  model: ClusterMapModel
  pods: NamespacePods | null
}

export interface PreviewRequest {
  mode: "update" | "create"
  // The body to send.
  manifest: unknown
  // The version editing started from. Null on creation.
  original: unknown
  // Where a body without namespace is created.
  defaultNamespace: string
}

const note = (id: string, text: string, details: string[] = []): Forecast => ({
  id: `policy:${id}`,
  group: "traffic",
  tone: "note",
  text,
  details,
})

// The namespace the body is placed in. If omitted or empty, the default namespace, as when sending
// to the API.
export const policyNamespace = ({
  manifest,
  defaultNamespace,
}: Pick<PreviewRequest, "manifest" | "defaultNamespace">): string =>
  text(record(record(manifest).metadata).namespace) || defaultNamespace

function selectionOf(
  labels: Record<string, string>[],
  { mode, original, manifest }: PreviewRequest,
  currentSpec: unknown,
  afterText: string,
): Forecast {
  const count = (spec: unknown) =>
    labels.filter((own) => matchesSelector(record(spec).podSelector, own))
      .length
  const now = count(currentSpec ?? record(original).spec)
  const next = count(record(manifest).spec)
  const finished = "Finished pods are not counted."
  return next === 0
    ? {
        ...note("selects", `Selects no pods ${afterText}`, [
          ...(mode === "update" ? [`Selects ${plural(now, "pod")} now.`] : []),
          finished,
        ]),
        tone: "warning",
      }
    : note(
        "selects",
        mode === "update"
          ? `Selects ${plural(now, "pod")} now, ${next} ${afterText}`
          : `Selects ${plural(next, "pod")} ${afterText}`,
        [finished],
      )
}

export interface PolicyPreview {
  items: Forecast[]
  // Whether the before-and-after difference could be produced. False when not fully read and when
  // saving would fail.
  compared: boolean
}

// Turns the difference before and after saving into forecasts. Heavy with many pairs, so a
// generator that can yield to the UI midway.
export function* policyPreview(
  { data, model, pods }: PreviewReads,
  request: PreviewRequest,
): Generator<undefined, PolicyPreview> {
  const { mode, manifest, original } = request
  const afterText = mode === "create" ? "after creating" : "after saving"
  const refused = (reason: string, details: string[] = []): PolicyPreview => ({
    items: [
      note("refused", `Reachability can't be previewed. ${reason}`, details),
    ],
    compared: false,
  })
  // Rewriting name or namespace is rejected by the same check as on save.
  const prepared = mode === "update" ? prepareUpdate(original, manifest) : null
  if (prepared && "error" in prepared) return refused(prepared.error)
  const { metadata, spec } = record(manifest)
  const problems = policyProblems(spec)
  if (problems.length > 0)
    return refused("Fix these fields first:", [...new Set(problems)])

  const namespace = policyNamespace(request)
  // With only generateName, the name is not decided yet.
  const name =
    text(record(metadata).name) || `${text(record(metadata).generateName)}…`
  const gaps = previewGaps(data)
  const readable = (kind: string) => !gaps.some((gap) => gap.kind === kind)
  const current = data.networkPolicies.find(
    (policy) =>
      policy.metadata.name === name && policy.metadata.namespace === namespace,
  )
  if (readable("NetworkPolicy")) {
    const { uid } = record(record(original).metadata)
    if (mode === "create" && current)
      return refused(
        `NetworkPolicy ${name} already exists in ${namespace}, so creating it would fail.`,
      )
    if (mode === "update" && !current)
      return refused(
        `NetworkPolicy ${name} is no longer in ${namespace}, so saving would fail.`,
      )
    // After saving, does not compare against values read before saving.
    if (
      mode === "update" &&
      Number(current?.metadata.generation) <
        Number(record(record(original).metadata).generation)
    )
      return refused(
        `NetworkPolicy ${name} was saved after the cluster was read. Choose Preview reachability again.`,
      )
    if (mode === "update" && current && current.metadata.uid !== uid)
      return refused(
        `NetworkPolicy ${name} was deleted and created again, so saving would fail.`,
      )
  }
  if (
    readable("Namespace") &&
    !data.namespaces.some((entry) => entry.metadata.name === namespace)
  )
    return refused(`Namespace ${namespace} was not found.`)

  const workloads = model.namespaces.flatMap((entry) => entry.workloads)
  const labels = readable("Pod")
    ? workloads.flatMap(({ live }) =>
        live
          .filter((pod) => pod.namespace === namespace)
          .map((pod) => pod.labels),
      )
    : pods?.namespace === namespace && "labels" in pods
      ? pods.labels
      : null
  const selection =
    labels === null
      ? note("selects", "Can't count the pods this policy selects", [
          pods?.namespace === namespace && "error" in pods
            ? pods.error
            : `The pods in ${namespace} were not read. Choose Preview reachability again.`,
        ])
      : selectionOf(labels, request, current?.spec, afterText)
  const changedSince =
    mode === "update" &&
    current?.metadata.generation !== undefined &&
    current.metadata.generation !== record(record(original).metadata).generation
      ? [
          note(
            "changed",
            "The spec of this policy has changed on the cluster since you opened it. The preview compares with the current version.",
          ),
        ]
      : []
  if (gaps.length > 0)
    return {
      items: [
        selection,
        ...changedSince,
        note(
          "gaps",
          `Reachability is not available, because not all of these could be read: ${gaps.map(({ kind }) => kind).join(", ")}.`,
          gaps.map(({ kind, reason }) => `${kind}: ${reason}`),
        ),
      ],
      compared: false,
    }

  const before = model.policies
  const key = `${namespace}/${name}`
  const source: PolicySource = { metadata: { name, namespace }, spec }
  const diff = yield* policyDiff(
    workloads,
    before,
    withPolicies(before, [key], [source]),
    [key],
    afterText,
  )
  const items = [
    selection,
    ...changedSince,
    ...diffForecasts(diff, afterText),
    ...(data.otherPolicyApis.length > 0
      ? [
          note(
            "other-apis",
            `Other policy APIs exist and are not evaluated: ${data.otherPolicyApis.join(", ")}.`,
          ),
        ]
      : []),
    ...(data.failed.some(({ kind }) => kind === "API groups")
      ? [note("other-apis", "Could not check whether other policy APIs exist.")]
      : []),
  ]
  return { items, compared: true }
}
