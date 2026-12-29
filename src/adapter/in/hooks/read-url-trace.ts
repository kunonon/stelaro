import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { type KindRead, readKind } from "@/adapter/in/hooks/read-ip-owner"
import { readEndpoints } from "@/adapter/in/hooks/service-backend"
import { stageOf, stuckAt } from "@/domain/connection-trace"
import {
  GATEWAY_KIND,
  HTTP_ROUTE_KIND,
  LISTENER_SET_KIND,
  parentFinder,
} from "@/domain/gateway-api"
import { record, text } from "@/domain/json"
import { cappedNote, namespacesNote } from "@/domain/read-note"
import {
  INGRESS_KIND,
  type ResourceKind,
  SERVICE_KIND,
} from "@/domain/resource"
import { serviceOf } from "@/domain/service-endpoints"
import {
  endpointsResult,
  notChecked,
  resourceItem,
  type StageResult,
  servicePortResult,
} from "@/domain/service-stages"
import { type StageItem, type Stages, worstState } from "@/domain/stages"
import {
  certificateResult,
  gatewayEntries,
  ingressEntries,
  noEntryResult,
  type TraceBackend,
  type TraceEntry,
  type TraceTls,
  type TraceUrl,
} from "@/domain/url-trace"
import type { ClusterApi } from "@/port/cluster-api"

type TraceApi = Pick<
  ClusterApi,
  "readObject" | "readObjects" | "readCertificate"
>

// A kind looked up from the cluster's kind list. absent means it is not included.
export interface FoundKind {
  kind: ResourceKind | null
  absent: boolean
  error: string
}

export interface UrlTrace {
  // Routes per entry point. If no entry point is found, one holding only the stage with the reason.
  entries: ({ key: string; title: string } & Stages)[]
  // Number of entry points found
  found: number
  // The range read and what could not be read
  notes: string[]
}

const INGRESS_CLASS_KIND: ResourceKind = {
  group: "networking.k8s.io",
  version: "v1",
  plural: "ingressclasses",
  kind: "IngressClass",
  namespaced: false,
  label: "IngressClasses",
}

const INGRESS_FIELDS = ["metadata/annotations", "spec"]
const GATEWAY_FIELDS = [
  "metadata/generation",
  "metadata/creationTimestamp",
  "spec",
  "status",
]

// Put the name and namespace not read into the body of rows
const objectsOf = ({ rows }: KindRead) =>
  rows.map(({ object, name, namespace }) => ({
    ...record(object),
    metadata: { ...record(record(object).metadata), name, namespace },
  }))

const nothing = (kind: ResourceKind): KindRead => ({
  kind,
  rows: [],
  only: [],
  truncated: false,
  failures: [],
})

const partOf = ({ only, truncated, failures }: KindRead) =>
  only.length > 0 || truncated || failures.length > 0

// Finds the Ingresses and HTTPRoutes receiving the URL and traces through the configuration to the
// Service, endpoints and certificate. Sends no traffic.
// Called once per press. If all namespaces are rejected, reads namespaces instead.
export async function readUrlTrace(
  api: TraceApi,
  connectionId: string,
  kinds: {
    slice: FoundKind
    route: FoundKind
    gateway: FoundKind
    listenerSet: FoundKind
  },
  url: TraceUrl,
  namespaces: readonly string[],
): Promise<UrlTrace> {
  const listed = (
    { kind, absent, error }: FoundKind,
    fallbackKind: ResourceKind,
    fields: readonly string[],
  ): Promise<KindRead> | KindRead =>
    kind
      ? readKind(api, connectionId, kind, fields, namespaces)
      : {
          ...nothing(fallbackKind),
          failures: absent
            ? []
            : [{ what: `${fallbackKind.kind}s`, reason: error }],
        }
  const [ingressRead, routeRead, gatewayRead, listenerSetRead] =
    await Promise.all([
      readKind(api, connectionId, INGRESS_KIND, INGRESS_FIELDS, namespaces),
      listed(kinds.route, HTTP_ROUTE_KIND, GATEWAY_FIELDS),
      listed(kinds.gateway, GATEWAY_KIND, GATEWAY_FIELDS),
      listed(kinds.listenerSet, LISTENER_SET_KIND, GATEWAY_FIELDS),
    ])
  const reads = [ingressRead, routeRead, gatewayRead, listenerSetRead]
  const ingresses = objectsOf(ingressRead)
  const gateway = gatewayEntries(
    objectsOf(routeRead),
    parentFinder(
      {
        gateways: objectsOf(gatewayRead),
        listenerSets: objectsOf(listenerSetRead),
      },
      (kind, namespace) => {
        const read = kind === GATEWAY_KIND.kind ? gatewayRead : listenerSetRead
        return (
          read.truncated ||
          (read.only.length > 0
            ? !read.only.includes(namespace)
            : read.failures.length > 0)
        )
      },
    ),
    url,
    !partOf(routeRead),
  )
  const entries = [...ingressEntries(ingresses, url), ...gateway.entries]
  // A Route whose parent is an unreadable Gateway appears as an entry point, so it does not remain
  // when entries is empty
  const complete = !partOf(ingressRead) && !partOf(routeRead)
  const traced = await Promise.all(entries.map(trace))
  return {
    found: entries.length,
    entries:
      entries.length === 0
        ? [
            {
              key: "none",
              // If any kind could not be read, do not say there is none
              title: complete ? "No entry point" : "Entry point not known",
              ...finish([
                stageOf(
                  "rule",
                  "Rule",
                  noEntryResult(ingresses, url, complete, gateway.dropped),
                ),
              ]),
            },
          ]
        : traced,
    notes: reads.flatMap(({ kind, only, truncated, failures }) => [
      ...(only.length > 0 ? [namespacesNote(kind.label, only)] : []),
      ...(truncated ? [cappedNote(kind.label)] : []),
      ...failures.map(
        ({ what, reason }) => `${what} could not be read: ${reason}`,
      ),
    ]),
  }

  function finish(
    stages: Stages["stages"],
    partly: readonly string[] = [],
  ): Stages {
    return { stages, stuck: stuckAt(stages, partly) }
  }

  async function trace(entry: TraceEntry) {
    const [rule, backends, tls] = await Promise.all([
      withClass(entry),
      Promise.all(entry.backends.map(readBackend)),
      entry.tls && readTls(entry.tls),
    ])
    const { target } = entry
    const stage = (id: "port" | "endpoints", title: string) => {
      if (entry.end) return stageOf(id, title, notChecked(entry.end))
      const items = backends.map((backend) => backend[id])
      // A backend that ended at an earlier stage does not hide the results of other backends
      const checked = items
        .map(({ state }) => state)
        .filter((state) => state !== "unreached")
      return stageOf(
        id,
        title,
        {
          state: worstState(checked.length > 0 ? checked : ["unreached"]),
          text: "",
          reasons: [],
        },
        items,
      )
    }
    const stages = [
      stageOf(
        "rule",
        "Rule",
        rule,
        target
          ? [
              {
                key: "target",
                label: `${target.kind} ${target.namespace}/${target.name}`,
                target,
                state: rule.state,
                text: "",
                reasons: [],
                since: "",
                verb: "",
              },
            ]
          : [],
      ),
      stage("port", "Service port"),
      stage("endpoints", "Endpoints"),
      ...(tls ? [tls] : []),
    ]
    // When only some backends are broken, it cannot be said to stop there
    const partly = (["port", "endpoints"] as const).filter((id) =>
      backends.some((backend) => backend[id].state !== "failed"),
    )
    return { key: entry.key, title: entry.title, ...finish(stages, partly) }
  }

  // Without an IngressClass, or if its existence cannot be checked, the accepting controller is not
  // determined
  async function withClass({
    rule,
    ingressClass,
  }: TraceEntry): Promise<StageResult> {
    if (ingressClass === "" || rule.state === "failed") return rule
    const read = await sendAlways(`get IngressClass ${ingressClass}`, () =>
      api.readObject(
        connectionId,
        { kind: INGRESS_CLASS_KIND, namespace: null, name: ingressClass },
        ["metadata/name"],
      ),
    )
    return read.kind === "refused"
      ? {
          ...rule,
          state: "unknown",
          reasons: [
            ...rule.reasons,
            read.code === 404
              ? `IngressClass ${ingressClass} does not exist, so no controller may be serving this Ingress.`
              : `IngressClass ${ingressClass} could not be read, so whether it exists was not checked: ${read.error}`,
          ],
        }
      : rule
  }

  async function readBackend({
    namespace,
    name,
    port: wanted,
    weight,
  }: TraceBackend): Promise<{ port: StageItem; endpoints: StageItem }> {
    const both = (port: StageResult, endpoints: StageResult) => {
      const item = (result: StageResult) => ({
        ...resourceItem("Service", { namespace, name }, result),
        ...(weight === null
          ? {}
          : {
              key: `${namespace}/${name}:${wanted}`,
              label: `Service ${namespace}/${name} (weight ${weight})`,
            }),
      })
      return { port: item(port), endpoints: item(endpoints) }
    }
    const read = await sendAlways(`get Service ${namespace} ${name}`, () =>
      api.readObject(connectionId, { kind: SERVICE_KIND, namespace, name }),
    )
    if (read.kind === "refused")
      return both(
        read.code === 404
          ? {
              state: "failed",
              text: "This Service does not exist",
              reasons: [],
            }
          : {
              state: "unknown",
              text: "This Service could not be read",
              reasons: [read.error],
            },
        notChecked("Depends on the Service"),
      )
    const service = serviceOf(read.object)
    const port = servicePortResult(service, wanted)
    if (!port.port) return both(port, notChecked("Depends on the Service port"))
    const endpoints = await readEndpoints(
      api,
      sendAlways,
      connectionId,
      kinds.slice,
      service,
      { withPods: true },
    )
    const result = endpointsResult(service, port.port, endpoints)
    return both(port, {
      ...result,
      reasons: [
        ...result.reasons,
        ...(endpoints.podsError
          ? [`Pods in namespace ${namespace}: ${endpoints.podsError}`]
          : []),
      ],
    })
  }

  async function readTls(tls: TraceTls) {
    if (tls.kind === "decided") return stageOf("tls", "TLS", tls.result)
    const items = await Promise.all(
      tls.secrets.map(async (secret) =>
        resourceItem(
          "Secret",
          secret,
          await readSecret(secret.namespace, secret.name),
        ),
      ),
    )
    // With several certificates, the one matching the host is used
    const good = items.some(({ state }) => state === "done")
    return stageOf(
      "tls",
      "TLS",
      {
        // For a Secret that cannot be asserted to be used, decide neither good nor bad. Per-Secret
        // results appear in the items.
        state:
          tls.doubts.length > 0
            ? "unknown"
            : good
              ? "done"
              : worstState(items.map(({ state }) => state)),
        text: "",
        reasons: tls.doubts,
      },
      items,
    )
  }

  async function readSecret(
    namespace: string,
    name: string,
  ): Promise<StageResult> {
    const read = await sendAlways(`get Secret ${namespace} ${name}`, () =>
      api.readCertificate(connectionId, namespace, name),
    )
    if (read.kind === "refused")
      return read.code === 404
        ? { state: "failed", text: "This Secret does not exist", reasons: [] }
        : {
            state: "unknown",
            text: "This Secret could not be read",
            reasons: [read.error],
          }
    return read.summary
      ? certificateResult(read.summary, url.host, Date.now())
      : {
          state: "failed",
          text: text(read.problem) || "It has no certificate",
          reasons: [],
        }
  }
}
