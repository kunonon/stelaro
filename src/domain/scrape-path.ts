import { list, record, text } from "@/domain/json"
import {
  type Condition,
  conditionsHold,
  selectorConditions,
} from "@/domain/network-policy"
import { plural } from "@/domain/plural"
import { conditionText } from "@/domain/policy-explain"
import { type Listed, listedNote } from "@/domain/read-note"
import { isFinished } from "@/domain/references"
import {
  labelsOf,
  podPortsOf,
  selectsLabels,
  servicePortsOf,
} from "@/domain/service-ports"
import {
  dependsOnNote,
  type Stage,
  type StageItem,
  type StageState,
  type Stages,
  worstState,
} from "@/domain/stages"

// Checks in stages whether ServiceMonitors and PodMonitors reach Prometheus scraping. Not judged by
// Pod readiness (unready Pods can also be scraped).

export const MONITORING_GROUP = "monitoring.coreos.com"

export const PROMETHEUS_FIELDS = [
  "metadata/name",
  "metadata/namespace",
  "spec/serviceMonitorSelector",
  "spec/serviceMonitorNamespaceSelector",
  "spec/podMonitorSelector",
  "spec/podMonitorNamespaceSelector",
  "spec/ignoreNamespaceSelectors",
]
export const SCRAPE_SERVICE_FIELDS = [
  "metadata/name",
  "metadata/namespace",
  "metadata/labels",
  "spec/ports",
  "spec/selector",
]
export const SCRAPE_POD_FIELDS = [
  // Needed to judge finished Pods (isFinished).
  "apiVersion",
  "kind",
  "metadata/name",
  "metadata/namespace",
  "metadata/labels",
  "spec/containers/name",
  "spec/containers/ports",
  "spec/initContainers/restartPolicy",
  "spec/initContainers/ports",
  "status/phase",
]

// The number of close candidates shown beside the wanted and actual values.
const NEAR = 3
// The number of matched targets listed in an item.
const SHOWN = 5

export interface Endpoint {
  port: string
  portNumber: number | null
  targetPort: string | number | null
}

export interface Monitor {
  kind: "ServiceMonitor" | "PodMonitor"
  uid: string
  namespace: string
  name: string
  labels: Record<string, string>
  selector: unknown
  // Namespaces searched for targets. null means all.
  namespaces: string[] | null
  endpoints: Endpoint[]
}

export function monitorOf(object: unknown): Monitor | null {
  const { apiVersion, kind, metadata, spec } = record(object)
  if (
    !text(apiVersion).startsWith(`${MONITORING_GROUP}/`) ||
    (kind !== "ServiceMonitor" && kind !== "PodMonitor")
  )
    return null
  const { uid, namespace, name, labels } = record(metadata)
  const { selector, namespaceSelector, endpoints, podMetricsEndpoints } =
    record(spec)
  const { any, matchNames } = record(namespaceSelector)
  const named = list(matchNames).map(text).filter(Boolean)
  return {
    kind,
    uid: text(uid),
    namespace: text(namespace),
    name: text(name),
    labels: labelsOf(labels),
    selector,
    namespaces:
      any === true ? null : named.length > 0 ? named : [text(namespace)],
    endpoints: list(
      kind === "ServiceMonitor" ? endpoints : podMetricsEndpoints,
    ).map((entry) => {
      const { port, portNumber, targetPort } = record(entry)
      return {
        port: text(port),
        portNumber: typeof portNumber === "number" ? portNumber : null,
        targetPort:
          typeof targetPort === "number" ||
          (typeof targetPort === "string" && targetPort !== "")
            ? targetPort
            : null,
      }
    }),
  }
}

// A ServiceMonitor targetPort cannot be checked without reading the Pods behind the Service.
export const needsPods = (monitor: Monitor) =>
  monitor.kind === "PodMonitor" ||
  monitor.endpoints.some(({ port, targetPort }) => !port && targetPort !== null)

const selectorFields = (monitor: Monitor) => {
  const prefix =
    monitor.kind === "ServiceMonitor" ? "serviceMonitor" : "podMonitor"
  return {
    selector: `${prefix}Selector`,
    namespaceSelector: `${prefix}NamespaceSelector`,
  }
}

// Whether the Monitor needs namespace labels. Namespaces are read only when needed.
export function needsNamespaceLabels(
  monitor: Monitor,
  prometheuses: readonly unknown[],
): boolean {
  const { namespaceSelector } = selectorFields(monitor)
  return prometheuses.some(
    (object) =>
      selectorConditions(record(record(object).spec)[namespaceSelector])
        .length > 0,
  )
}

export interface PrometheusList extends Listed {
  kind: "Prometheus" | "PrometheusAgent"
}

interface Selection {
  item: StageItem
  name: string
  ignoresNamespaceSelectors: boolean
}

const labelsText = (labels: Record<string, string>) =>
  Object.entries(labels)
    .map(([key, value]) => `${key}=${value}`)
    .join(", ") || "no labels"

const wantedText = (conditions: readonly Condition[]) =>
  conditions.map(conditionText).join(", ")

function selectionOf(
  monitor: Monitor,
  kind: PrometheusList["kind"],
  object: unknown,
  namespaceLabels: Record<string, string> | null,
  namespaceError: string,
): Selection {
  const { metadata, spec } = record(object)
  const name = text(record(metadata).name)
  const namespace = text(record(metadata).namespace)
  const fields = selectorFields(monitor)
  const selector = record(spec)[fields.selector]
  const namespaceSelector = record(spec)[fields.namespaceSelector]
  const [state, words]: [StageState, string] = (() => {
    // An unwritten selector selects nothing, and an empty selector selects everything.
    if (selector === undefined || selector === null)
      return [
        "failed",
        `Selects no ${monitor.kind}: ${fields.selector} is not set`,
      ]
    const wanted = selectorConditions(selector)
    if (!conditionsHold(wanted, monitor.labels))
      return [
        "failed",
        `Wants labels ${wantedText(wanted)}; this ${monitor.kind} has ${labelsText(monitor.labels)}`,
      ]
    if (namespaceSelector === undefined || namespaceSelector === null)
      return namespace === monitor.namespace
        ? ["done", `Selects this ${monitor.kind}`]
        : [
            "failed",
            `Looks only in namespace ${namespace}: ${fields.namespaceSelector} is not set`,
          ]
    const wantedNamespace = selectorConditions(namespaceSelector)
    if (wantedNamespace.length === 0)
      return ["done", `Selects this ${monitor.kind}`]
    if (!namespaceLabels)
      return [
        "unknown",
        `Could not read the labels of namespace ${monitor.namespace}: ${namespaceError}`,
      ]
    return conditionsHold(wantedNamespace, namespaceLabels)
      ? ["done", `Selects this ${monitor.kind}`]
      : [
          "failed",
          `Wants namespace labels ${wantedText(wantedNamespace)}; namespace ${monitor.namespace} has ${labelsText(namespaceLabels)}`,
        ]
  })()
  return {
    name: `${kind}/${name}`,
    ignoresNamespaceSelectors: record(spec).ignoreNamespaceSelectors === true,
    item: {
      key: `${kind}/${namespace}/${name}`,
      label: `${kind}/${name} in ${namespace}`,
      target: { group: MONITORING_GROUP, kind, namespace, name },
      state,
      text: words,
      reasons: [],
      since: "",
      verb: "",
    },
  }
}

function selectionStage(
  prometheuses: readonly PrometheusList[],
  selections: readonly Selection[],
): Stage {
  const title = "Selected by Prometheus"
  const gaps = prometheuses
    .map((listed) => listedNote(`${listed.kind} resources`, listed))
    .filter(Boolean)
  const selecting = selections.filter(({ item }) => item.state === "done")
  const state: StageState =
    selecting.length > 0
      ? "done"
      : gaps.length > 0 ||
          selections.some(({ item }) => item.state === "unknown")
        ? "unknown"
        : "failed"
  return {
    id: "selected",
    title,
    state,
    text:
      state === "failed" && selections.length === 0
        ? "No Prometheus or PrometheusAgent was found"
        : "",
    notes: gaps,
    // If something matches, do not list what does not.
    items: (selecting.length > 0 ? selecting : selections).map(
      ({ item }) => item,
    ),
  }
}

const metadataOf = (object: unknown) => record(record(object).metadata)

function targetStage(
  monitor: Monitor,
  candidates: Listed,
  selecting: readonly Selection[],
): { stage: Stage; matched: unknown[] } {
  const noun = monitor.kind === "ServiceMonitor" ? "Service" : "Pod"
  const id = "target"
  const title = `Selects a ${noun}`
  const ignoring = selecting.filter((one) => one.ignoresNamespaceSelectors)
  const names = ignoring.map(({ name }) => name).join(", ")
  const [ignores, them] =
    ignoring.length === 1 ? ["ignores", "it"] : ["ignore", "them"]
  const allIgnore = ignoring.length > 0 && ignoring.length === selecting.length
  const scope = allIgnore ? [monitor.namespace] : monitor.namespaces
  const notes = allIgnore
    ? [
        `${names} ${ignores} namespaceSelector, so only namespace ${monitor.namespace} counts.`,
      ]
    : []
  const inScope = (candidates.items ?? []).filter(
    (object) =>
      (scope === null || scope.includes(text(metadataOf(object).namespace))) &&
      // Finished Pods are not scraped.
      !(noun === "Pod" && isFinished(object)),
  )
  const wanted = selectorConditions(monitor.selector)
  const labelsFor = (object: unknown) => labelsOf(metadataOf(object).labels)
  const matched = inScope.filter((object) =>
    conditionsHold(wanted, labelsFor(object)),
  )
  if (ignoring.length > 0 && !allIgnore)
    notes.push(
      `${names} ${ignores} namespaceSelector. For ${them}, ${matched.some((object) => text(metadataOf(object).namespace) === monitor.namespace) ? `only the matches in namespace ${monitor.namespace} count` : `no ${noun} is selected: nothing matches in namespace ${monitor.namespace}`}.`,
    )
  const where =
    scope === null
      ? "in any namespace"
      : `in namespace${scope.length === 1 ? "" : "s"} ${scope.join(", ")}`
  const gap = listedNote(`${noun}s`, candidates)
  if (matched.length === 0) {
    const unsure = candidates.items === null || gap !== ""
    if (!unsure) {
      notes.push(
        `Wants labels ${wantedText(wanted) || "(any)"} ${where}.`,
        ...[...inScope]
          .map((object) => ({
            object,
            hits: wanted.filter((one) =>
              conditionsHold([one], labelsFor(object)),
            ).length,
          }))
          .sort((a, b) => b.hits - a.hits)
          .slice(0, NEAR)
          .map(
            ({ object }) =>
              `${noun} ${text(metadataOf(object).namespace)}/${text(metadataOf(object).name)} has ${labelsText(labelsFor(object))}.`,
          ),
        ...(inScope.length > NEAR
          ? [
              `${plural(inScope.length - NEAR, `more ${noun}`)} ${inScope.length - NEAR === 1 ? "does" : "do"} not match either.`,
            ]
          : []),
      )
    }
    return {
      matched,
      stage: {
        id,
        title,
        state: unsure ? "unknown" : "failed",
        text: unsure ? gap : `No ${noun} matches`,
        notes,
        items: [],
      },
    }
  }
  if (gap) notes.push(gap)
  return {
    matched,
    stage: {
      id,
      title,
      state: "done",
      text: `${plural(matched.length, noun)} ${matched.length === 1 ? "matches" : "match"} ${where}`,
      notes,
      items: matched.slice(0, SHOWN).map((object) => {
        const namespace = text(metadataOf(object).namespace)
        const name = text(metadataOf(object).name)
        return {
          key: `${namespace}/${name}`,
          label: `${noun}/${name} in ${namespace}`,
          target: { group: "", kind: noun, namespace, name },
          state: "done" as const,
          text: "",
          reasons: [],
          since: "",
          verb: "",
        }
      }),
    },
  }
}

// Pods behind a ServiceMonitor's target Service.
const podsBehind = (service: unknown, pods: readonly unknown[]) =>
  pods.filter(
    (pod) =>
      metadataOf(pod).namespace === metadataOf(service).namespace &&
      selectsLabels(
        labelsOf(record(record(service).spec).selector),
        labelsOf(metadataOf(pod).labels),
      ),
  )

const declaredText = (ports: readonly { name: string; port: number }[]) =>
  [
    ...new Set(
      ports.map(({ name, port }) =>
        name ? `${name} (${port})` : String(port),
      ),
    ),
  ].join(", ") || "none"

function endpointItem(
  monitor: Monitor,
  endpoint: Endpoint,
  index: number,
  matched: readonly unknown[],
  pods: Listed,
  // Text for an incomplete target list. If incomplete, do not say nothing was found.
  gap: string,
): StageItem {
  const { port, portNumber, targetPort } = endpoint
  const item = (
    label: string,
    state: StageState,
    words: string,
  ): StageItem => ({
    key: String(index),
    label,
    target: null,
    state,
    text: words,
    reasons: [],
    since: "",
    verb: "",
  })
  const podPorts = (of: readonly unknown[]) => of.flatMap(podPortsOf)
  // A ServiceMonitor port is a Service port name; others are Pod ports.
  if (monitor.kind === "ServiceMonitor" && port) {
    const declared = matched.flatMap((service) =>
      servicePortsOf(record(service).spec),
    )
    const found = declared.some(({ name }) => name === port)
    if (found)
      return item(`port ${port}`, "done", "Found on a matching Service")
    return gap
      ? item(`port ${port}`, "unknown", gap)
      : item(
          `port ${port}`,
          "failed",
          `Not found. Service ports: ${declaredText(declared)}`,
        )
  }
  const wanted = port || (targetPort ?? portNumber)
  if (wanted === null)
    return item(
      `endpoint ${index + 1}`,
      "done",
      "No port is named, so every declared port is used",
    )
  const field = port
    ? "port"
    : targetPort !== null
      ? "targetPort"
      : "portNumber"
  const label = `${field} ${wanted}`
  const behind =
    monitor.kind === "PodMonitor"
      ? matched
      : matched.flatMap((service) => podsBehind(service, pods.items ?? []))
  const declared = podPorts(behind)
  if (
    declared.some((entry) =>
      typeof wanted === "number"
        ? entry.port === wanted
        : entry.name === wanted,
    )
  )
    return item(label, "done", "Found on a matching Pod")
  const missing =
    gap || (monitor.kind === "ServiceMonitor" ? listedNote("Pods", pods) : "")
  return missing
    ? item(label, "unknown", missing)
    : item(label, "failed", `Not found. Pod ports: ${declaredText(declared)}`)
}

function portStage(
  monitor: Monitor,
  target: Stage,
  matched: readonly unknown[],
  pods: Listed,
  candidates: Listed,
): Stage {
  const gap = listedNote(
    monitor.kind === "ServiceMonitor" ? "Services" : "Pods",
    candidates,
  )
  const stage = { id: "port", title: "Port found", notes: [] as string[] }
  if (target.state === "failed")
    return { ...stage, state: "unreached", text: "", items: [] }
  if (monitor.endpoints.length === 0)
    return {
      ...stage,
      state: "failed",
      text: "No endpoint is defined, so nothing is scraped",
      items: [],
    }
  if (matched.length === 0)
    return {
      ...stage,
      state: "unknown",
      text: dependsOnNote(
        monitor.kind === "ServiceMonitor" ? "Service" : "Pod",
      ),
      items: [],
    }
  const items = monitor.endpoints.map((endpoint, index) =>
    endpointItem(monitor, endpoint, index, matched, pods, gap),
  )
  return {
    ...stage,
    state: worstState(items.map(({ state }) => state)),
    text: "",
    items,
  }
}

export function scrapeStages({
  monitor,
  prometheuses,
  namespaceLabels,
  namespaceError,
  candidates,
  pods,
}: {
  monitor: Monitor
  prometheuses: readonly PrometheusList[]
  // null if not read or unreadable.
  namespaceLabels: Record<string, string> | null
  namespaceError: string
  // Services for ServiceMonitor, Pods for PodMonitor.
  candidates: Listed
  // Pods for checking a ServiceMonitor targetPort.
  pods: Listed
}): Stages {
  const selections = prometheuses.flatMap(({ kind, items }) =>
    (items ?? []).map((object) =>
      selectionOf(monitor, kind, object, namespaceLabels, namespaceError),
    ),
  )
  const { stage, matched } = targetStage(
    monitor,
    candidates,
    selections.filter(({ item }) => item.state === "done"),
  )
  const stages = [
    selectionStage(prometheuses, selections),
    stage,
    portStage(monitor, stage, matched, pods, candidates),
  ]
  // The first broken stage. A stage that just cannot be decided is not called broken.
  return {
    stages,
    stuck: stages.find(({ state }) => state === "failed")?.id ?? null,
  }
}
