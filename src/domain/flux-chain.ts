// Rules for deciding where a Flux Kustomization or HelmRelease is stuck. The state is read from the
// Ready Condition written by the controller. While Ready is False, the controller does not advance
// status.observedGeneration. It always advances the Condition's observedGeneration.
import { isRecord, list, record, text } from "@/domain/json"
import { FLUX_HELM_RELEASE, FLUX_KUSTOMIZATION } from "@/domain/managed-by"
import type { Check } from "@/domain/references"
import { apiGroupOf, type RelatedRef } from "@/domain/resource"

export const FLUX_SOURCE_GROUP = "source.toolkit.fluxcd.io"

export const FLUX_CHAIN_FIELDS: readonly string[] = [
  "apiVersion",
  "kind",
  "metadata/name",
  "metadata/namespace",
  "metadata/generation",
  "spec/type",
  "spec/suspend",
  "spec/dependsOn",
  "spec/sourceRef",
  "spec/chart",
  "spec/chartRef",
  "status/conditions",
  "status/observedGeneration",
  "status/helmChart",
]

// Limit on the number followed.
export const FLUX_LIMIT = 40

export type FluxState =
  | "ready"
  | "failed"
  | "waiting"
  | "progressing"
  | "suspended"
  | "missing"
  | "unknown"

export type FluxRole = "source" | "chart" | "dependency"

export interface FluxLink {
  role: FluxRole
  ref: RelatedRef
  // The expression that decides instead of Ready whether a dependency is ready. Empty if none.
  readyExpr: string
}

export interface FluxNode {
  role: FluxRole | "self"
  ref: RelatedRef
  state: FluxState
  // Whether it is ready as seen by the waiting side. A suspended object does not hold others up if
  // it was last ready.
  met: boolean
  // Whether it is the source of the blockage (stopped for its own reason).
  blocked: boolean
  // reason and message of the Ready Condition.
  reason: string
  message: string
  // A sentence added here (why it cannot be decided, why it is waiting).
  note: string
  children: FluxNode[]
  // Whether upstream was omitted because the same object already appeared elsewhere.
  repeated: boolean
}

export const fluxKey = ({ group, kind, namespace, name }: RelatedRef) =>
  [group, kind, namespace, name].join("/")

const nameOf = ({ kind, name }: RelatedRef) => `${kind}/${name}`

export const isFluxKind = (kind: { group: string; kind: string }) =>
  [FLUX_KUSTOMIZATION, FLUX_HELM_RELEASE].some(
    (flux) => flux.group === kind.group && flux.kind === kind.kind,
  )

// Direct upstream. A reference without a namespace points to the namespace of the referrer.
export function upstreamOf(object: unknown, ref: RelatedRef): FluxLink[] {
  const spec = record(record(object).spec)
  const refTo = (value: unknown, own: { group: string; kind?: string }) => {
    const { apiVersion, kind, namespace, name } = record(value)
    return {
      group: apiVersion ? apiGroupOf(text(apiVersion)) : own.group,
      kind: own.kind ?? text(kind),
      namespace: text(namespace) || ref.namespace,
      name: text(name),
    }
  }
  const links: FluxLink[] = []
  const add = (role: FluxRole, ref: RelatedRef, readyExpr = "") => {
    const known = links.some((link) => fluxKey(link.ref) === fluxKey(ref))
    if (ref.name && ref.kind && !known) links.push({ role, ref, readyExpr })
  }
  const source = { group: FLUX_SOURCE_GROUP }
  if (ref.kind === "HelmChart" || ref.kind === FLUX_KUSTOMIZATION.kind)
    if (isRecord(spec.sourceRef)) add("source", refTo(spec.sourceRef, source))
  if (ref.kind === FLUX_HELM_RELEASE.kind) {
    if (isRecord(spec.chartRef)) {
      const chart = refTo(spec.chartRef, source)
      add(chart.kind === "HelmChart" ? "chart" : "source", chart)
    } else {
      const { sourceRef } = record(record(spec.chart).spec)
      if (isRecord(sourceRef)) add("source", refTo(sourceRef, source))
      // <namespace>/<name> (HelmChart) or <kind>/<namespace>/<name>
      const parts = text(record(record(object).status).helmChart).split("/")
      const [name, namespace, kind = "HelmChart"] = parts.reverse()
      if (name && namespace)
        add("chart", { group: FLUX_SOURCE_GROUP, kind, namespace, name })
    }
  }
  if (isFluxKind(ref))
    for (const dependency of list(spec.dependsOn))
      add(
        "dependency",
        refTo(dependency, { group: ref.group, kind: ref.kind }),
        text(record(dependency).readyExpr),
      )
  return links
}

interface Standing {
  state: FluxState
  met: boolean
  reason: string
  message: string
  // Whether it is waiting for upstream. sources means only that the source or chart could not be
  // fetched, so if upstream is ready it is treated as its own failure.
  waits: "" | "always" | "sources"
}

const ALWAYS_WAITING = new Set(["DependencyNotReady", "SourceNotReady"])

// The state known from that resource alone, without looking upstream.
function standingOf(object: unknown, ref: RelatedRef): Standing {
  const { metadata, spec, status } = record(object)
  const { suspend, type } = record(spec)
  const { conditions, observedGeneration } = record(status)
  const generation = record(metadata).generation
  const ready = list(conditions)
    .map(record)
    .find((condition) => condition.type === "Ready")
  const found = (state: FluxState, waits: Standing["waits"] = "") => ({
    // A suspended object is distinguished from failure and waiting. It does not progress until
    // resumed.
    state: suspend === true ? "suspended" : state,
    met: state === "ready",
    reason: text(ready?.reason),
    message: text(ready?.message),
    waits: suspend === true ? ("" as const) : waits,
  })
  const behind = (seen: unknown) =>
    typeof seen === "number" &&
    typeof generation === "number" &&
    seen !== generation
  // An OCI HelmRepository only records a location and has no status.
  if (!ready && ref.kind === "HelmRepository" && type === "oci")
    return found("ready")
  if (ready?.status === "True" && !behind(observedGeneration))
    return found("ready")
  // The content after the fix has not been looked at yet.
  if (ready?.status !== "False" || behind(ready.observedGeneration))
    return found("progressing")
  const reason = text(ready.reason)
  if (ALWAYS_WAITING.has(reason)) return found("waiting", "always")
  const forSource =
    ref.kind === "HelmChart"
      ? reason === "SourceUnavailable" || reason === "NoSourceArtifact"
      : reason === "ArtifactFailed"
  return forSource ? found("waiting", "sources") : found("failed")
}

// Whether upstream needs to be read. What lies beyond a ready object is not a reason for the
// blockage. Only HelmChart, an intermediate step, is always read.
export const expands = (object: unknown, ref: RelatedRef) =>
  ref.kind === "HelmChart" || !standingOf(object, ref).met

type Checks = ReadonlyMap<string, Check>

// The state decided together with upstream. Upstream is looked at only when waiting for a source or
// chart.
function judge(
  object: unknown,
  ref: RelatedRef,
  checks: Checks,
  path: readonly string[] = [],
): Standing {
  const standing = standingOf(object, ref)
  if (standing.waits !== "sources") return standing
  const allReady = upstreamOf(object, ref)
    .filter(({ role }) => role !== "dependency")
    .every(({ ref }) => {
      const key = fluxKey(ref)
      const check = checks.get(key)
      return (
        check?.state === "found" &&
        !path.includes(key) &&
        judge(check.object, ref, checks, [...path, key]).met
      )
    })
  return allReady ? { ...standing, state: "failed", waits: "" } : standing
}

// The tree followed upstream from the opened resource. checks holds the read results per fluxKey
// and does not include anything past the limit. The source of failure is not narrowed to one. An
// object that appears a second time does not repeat its upstream.
export function fluxChain(
  root: unknown,
  rootRef: RelatedRef,
  checks: Checks,
): FluxNode {
  const shown = new Set<string>()
  const visit = (
    link: Omit<FluxLink, "role"> & { role: FluxNode["role"] },
    check: Check | undefined,
    path: readonly RelatedRef[],
  ): FluxNode => {
    const { role, ref, readyExpr } = link
    const node = (state: FluxState, rest: Partial<FluxNode> = {}) => ({
      role,
      ref,
      state,
      met: false,
      blocked: state === "failed" || state === "missing",
      reason: "",
      message: "",
      note: "",
      children: [],
      repeated: false,
      ...rest,
    })
    const key = fluxKey(ref)
    const at = path.findIndex((passed) => fluxKey(passed) === key)
    if (at >= 0)
      return node("unknown", {
        note: `Circular dependency: ${[...path.slice(at), ref].map(nameOf).join(" → ")}`,
      })
    if (!check)
      return node("unknown", {
        note: `Not read, because only the first ${FLUX_LIMIT} resources are followed.`,
      })
    if (check.state === "missing") return node("missing")
    if (check.state !== "found")
      return node("unknown", {
        note:
          check.state === "unknown" ? `Could not read it: ${check.reason}` : "",
      })
    const { state, met, reason, message, waits } = judge(
      check.object,
      ref,
      checks,
    )
    if (readyExpr)
      return node("unknown", {
        reason,
        message,
        note: `readyExpr decides when this dependency is met, and it can't be evaluated here. Its own Ready condition ${
          met ? "is met" : "is not met"
        }.`,
      })
    const repeated = shown.has(key)
    shown.add(key)
    const links =
      path.length === 0 || expands(check.object, ref)
        ? upstreamOf(check.object, ref)
        : []
    const children = repeated
      ? []
      : links.map((link) =>
          visit(link, checks.get(fluxKey(link.ref)), [...path, ref]),
        )
    const awaited = children.filter(
      (child) =>
        (child.role === "dependency") === (reason === "DependencyNotReady"),
    )
    return node(state, {
      met,
      // If suspended while not ready, what follows does not progress until it is resumed.
      blocked: state === "failed" || (state === "suspended" && !met),
      reason,
      message,
      children,
      repeated: repeated && links.length > 0,
      note:
        waits === "always" &&
        awaited.length > 0 &&
        awaited.every((child) => child.met)
          ? reason === "DependencyNotReady"
            ? "Every dependency is ready now. Flux checks again at its next retry."
            : "The source is ready now. Flux checks again at its next retry."
          : "",
    })
  }
  return visit(
    { role: "self", ref: rootRef, readyExpr: "" },
    { state: "found", object: root },
    [],
  )
}

// A stamp for re-reading when the state changes.
export function fluxStamp(object: unknown): string {
  const { metadata, spec, status } = record(object)
  const { conditions, lastAppliedRevision, helmChart } = record(status)
  const ready = list(conditions)
    .map(record)
    .find((condition) => condition.type === "Ready")
  return JSON.stringify([
    record(metadata).generation,
    record(spec).suspend,
    ready?.status,
    ready?.reason,
    ready?.lastTransitionTime,
    lastAppliedRevision,
    helmChart,
  ])
}
