import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { readIpOwner } from "@/adapter/in/hooks/read-ip-owner"
import { readEndpoints } from "@/adapter/in/hooks/service-backend"
import { DNS_NAMESPACES, findDnsService } from "@/domain/cluster-dns"
import {
  type DnsRead,
  dnsItem,
  externalPolicyResult,
  type NamedPod,
  type PolicyReads,
  podPortResult,
  policyResult,
  stageOf,
  stuckAt,
} from "@/domain/connection-trace"
import { type Destination, portOfDestination } from "@/domain/destination"
import { normalIp } from "@/domain/ip-owner"
import { list, record, text } from "@/domain/json"
import {
  type PolicySource,
  policyContext,
  policyPodOf,
} from "@/domain/network-policy"
import { cappedNote } from "@/domain/read-note"
import {
  NAMESPACE_KIND,
  NETWORK_POLICY_KIND,
  POD_KIND,
  type ResourceKind,
  type ResourceRow,
  SERVICE_KIND,
} from "@/domain/resource"
import { SERVICE_POD_FIELDS } from "@/domain/row-fields"
import { endpointNamed, serviceOf } from "@/domain/service-endpoints"
import {
  hostAliasIp,
  type NamePlan,
  namePlan,
  type ServiceName,
} from "@/domain/service-names"
import {
  isHeadless,
  labelsOf,
  podPortFor,
  selectorQuery,
  servicePortsOf,
} from "@/domain/service-ports"
import {
  clusterIpsOf,
  endpointsResult,
  localTrafficProblem,
  moreUnready,
  notChecked,
  resourceItem,
  type ServiceRead,
  type StageResult,
  servicePortResult,
  unreadyItems,
} from "@/domain/service-stages"
import { dependsOnNote, type StageItem, type Stages } from "@/domain/stages"
import type { ClusterApi } from "@/port/cluster-api"

type TraceApi = Pick<ClusterApi, "readObject" | "readObjects">

// Where a name or IP points
type Route =
  | { kind: "service"; namespace: string; name: string; object: unknown }
  // Connects directly to a Pod, without a Service
  | { kind: "pod"; namespace: string; name: string; readyKnown: boolean }
  // When sure is false, it may be a Service or Pod in the unread range
  | { kind: "external"; sure: boolean }
  // Why later stages are not examined
  | { kind: "none"; reason: string }

interface NameFound {
  result: StageResult
  items: StageItem[]
  route: Route
}

// An item listed only as grounds
const GROUNDS: StageResult = { state: "done", text: "", reasons: [] }

const UNSEARCHED =
  "Not found in the cluster's search domains. The node's own search domains were not checked."

// Put the name and namespace not read into the body of list rows
const podOfRow = ({ object, name, namespace }: ResourceRow): NamedPod =>
  policyPodOf({
    ...record(object),
    metadata: { ...record(record(object).metadata), name, namespace },
  })

// Traces through the configuration from a Pod to a destination. Sends no traffic. Called once per
// press, so the memory of rejections is not used.
export async function readConnectionTrace(
  api: TraceApi,
  connectionId: string,
  sliceKind: { kind: ResourceKind | null; error: string },
  // The body of the source Pod
  pod: unknown,
  destination: Destination,
): Promise<Stages> {
  const sender = policyPodOf(pod)
  const { host } = destination
  const wanted = portOfDestination(destination) ?? 0

  const services = new Map<string, Promise<ServiceRead>>()
  const readService = (namespace: string, name: string) => {
    const key = `${namespace}/${name}`
    const known = services.get(key)
    if (known) return known
    const read = sendAlways(`get Service ${key}`, () =>
      api.readObject(connectionId, { kind: SERVICE_KIND, namespace, name }),
    ).then(
      (outcome): ServiceRead =>
        outcome.kind === "read"
          ? { state: "read", object: outcome.object }
          : outcome.code === 404
            ? { state: "missing" }
            : { state: "unknown", reason: outcome.error },
    )
    services.set(key, read)
    return read
  }
  let dnsService: ReturnType<typeof readDnsService> | null = null
  const endpointsOf = (object: unknown) =>
    readEndpoints(api, sendAlways, connectionId, sliceKind, serviceOf(object), {
      withPods: true,
    })

  const found = await findDestination()
  const { route } = found
  const dns = await readDns()
  // Policies and labels of the namespaces used for evaluation: both sides of the traffic and the
  // DNS Service side
  const policies = await readPolicies([
    sender.namespace,
    ...("namespace" in route ? [route.namespace] : []),
    ...(dns?.read ? [dns.read.namespace] : []),
  ])
  const name = nameStage()
  if (route.kind === "none") {
    const rest = notChecked(route.reason)
    return finish([
      name,
      stageOf("port", "Service port", rest),
      stageOf("endpoints", "Endpoints", rest),
      stageOf("policy", "Network policy", rest),
    ])
  }
  if (route.kind === "external") {
    const rest = notChecked(
      route.sure
        ? "Not a Service in this cluster"
        : "Not found among the Services that were read",
    )
    return finish([
      name,
      stageOf("port", "Service port", rest),
      stageOf("endpoints", "Endpoints", rest),
      stageOf(
        "policy",
        "Network policy",
        externalPolicyResult(sender, policies, route.sure),
      ),
    ])
  }
  return route.kind === "pod" ? podStages(route) : serviceStages(route)

  function finish(
    stages: Stages["stages"],
    partly: readonly string[] = [],
  ): Stages {
    return { stages, stuck: stuckAt(stages, partly) }
  }

  // The name stage. Whether the name lookup request reaches the DNS Service is also added here.
  function nameStage() {
    const { result, items } = found
    const checked = dns?.read
      ? dnsItem(sender, dns.read, policies)
      : { item: null, notes: dns?.notes ?? [], blocked: false }
    return stageOf(
      "name",
      "Name",
      {
        ...result,
        ...(checked.blocked && result.state !== "failed"
          ? {
              state: "unknown" as const,
              text: `${result.text}. Traffic to the DNS Service is blocked; a node-local DNS cache may still answer`,
            }
          : {}),
        reasons: [...result.reasons, ...checked.notes],
      },
      [...items, ...(checked.item ? [checked.item] : [])],
    )
  }

  async function serviceStages({
    namespace,
    name: serviceName,
    object,
  }: Extract<Route, { kind: "service" }>): Promise<Stages> {
    const service = serviceOf(object)
    const headless = isHeadless(record(object).spec)
    const port = headless ? null : servicePortResult(service, wanted)
    if (service.externalName !== null || (port && port.port === null)) {
      const rest = notChecked("Depends on the Service port")
      return finish([
        name,
        stageOf(
          "port",
          "Service port",
          port ?? servicePortResult(service, wanted),
        ),
        stageOf("endpoints", "Endpoints", rest),
        stageOf("policy", "Network policy", rest),
      ])
    }
    const reads = await endpointsOf(object)
    const servicePort = port?.port ?? null
    const endpoints = endpointsResult(service, servicePort, reads)
    const local =
      servicePort && endpoints.state === "done"
        ? localTrafficProblem(object, servicePort, reads.slices, pod)
        : null
    const names = new Set(endpoints.pods)
    const ready = (reads.pods?.rows ?? [])
      .filter((row) => names.has(row.name))
      .map(podOfRow)
    const portStage = stageOf(
      "port",
      "Service port",
      port ??
        podPortResult(
          wanted,
          service.ports,
          ready,
          ready.length === endpoints.pods.length && endpoints.others === 0,
        ),
    )
    const endpointStage = stageOf(
      "endpoints",
      "Endpoints",
      {
        ...endpoints,
        ...local,
        reasons: [
          ...(local?.reasons ?? []),
          ...(reads.slices ? endpoints.notes : endpoints.reasons),
          ...moreUnready(endpoints.unready),
          ...(reads.podsError
            ? [`Pods in namespace ${namespace}: ${reads.podsError}`]
            : []),
        ],
      },
      unreadyItems(endpoints, namespace),
    )
    if (endpointStage.state !== "done")
      return finish([
        name,
        portStage,
        endpointStage,
        stageOf(
          "policy",
          "Network policy",
          notChecked(
            endpointStage.state === "unknown"
              ? dependsOnNote("Endpoints")
              : local
                ? "No endpoint receives traffic from this pod"
                : "There is no ready endpoint to check",
          ),
        ),
      ])
    if (ready.length < endpoints.pods.length)
      return finish([
        name,
        portStage,
        endpointStage,
        stageOf("policy", "Network policy", {
          state: "unknown",
          text: `The pods behind ${namespace}/${serviceName} could not be read`,
          reasons: [],
        }),
      ])
    const policy = policyResult(
      sender,
      ready,
      (receiver) => {
        const target = servicePort
          ? podPortFor(servicePort, receiver.ports)
          : wanted
        return target === null ? null : { protocol: "TCP", port: target }
      },
      servicePort && {
        clusterIPs: clusterIpsOf(object),
        port: { protocol: "TCP", port: wanted },
      },
      policies,
    )
    return finish(
      [
        name,
        portStage,
        endpointStage,
        stageOf("policy", "Network policy", policy, policy.items),
      ],
      policy.partly ? ["policy"] : [],
    )
  }

  async function podStages({
    namespace,
    name: podName,
    readyKnown,
  }: Extract<Route, { kind: "pod" }>): Promise<Stages> {
    const read = await sendAlways(`get Pod ${namespace} ${podName}`, () =>
      api.readObject(
        connectionId,
        { kind: POD_KIND, namespace, name: podName },
        ["metadata/name", "metadata/namespace", ...SERVICE_POD_FIELDS],
      ),
    )
    if (read.kind === "refused") {
      const unread: StageResult = {
        state: "unknown",
        text: `Pod ${namespace}/${podName} could not be read`,
        reasons: [read.error],
      }
      return finish([
        name,
        stageOf("port", "Service port", unread),
        stageOf("endpoints", "Endpoints", unread),
        stageOf("policy", "Network policy", unread),
      ])
    }
    const receiver = policyPodOf(read.object)
    const status = record(record(read.object).status)
    const phase = text(status.phase)
    const ready =
      readyKnown ||
      list(status.conditions)
        .map(record)
        .some(({ type, status }) => type === "Ready" && status === "True")
    const policy = policyResult(
      sender,
      [receiver],
      () => ({ protocol: "TCP", port: wanted }),
      null,
      policies,
    )
    return finish(
      [
        name,
        stageOf(
          "port",
          "Service port",
          podPortResult(wanted, [], [receiver], true),
        ),
        stageOf(
          "endpoints",
          "Endpoints",
          {
            state: ready ? "done" : "unknown",
            text: ready
              ? `Pod ${podName} is ready`
              : `Pod ${podName} is ${phase || "in an unknown phase"} and not ready`,
            reasons: ready
              ? []
              : [
                  "A pod can accept connections to its own IP before it is ready.",
                ],
          },
          [
            resourceItem(
              "Pod",
              { namespace, name: podName },
              { ...GROUNDS, state: ready ? "done" : "waiting" },
            ),
          ],
        ),
        stageOf("policy", "Network policy", policy, policy.items),
      ],
      [],
    )
  }

  async function findDestination(): Promise<NameFound> {
    const alias = hostAliasIp(host, pod)
    const ip = normalIp(alias || host)
    if (host === "localhost" || ip?.startsWith("127.") || ip === "::1")
      return {
        result: {
          state: "unknown",
          text: "This is the pod itself. Only a container of this pod can answer",
          reasons: [],
        },
        items: [],
        route: { kind: "none", reason: "The address is this pod itself" },
      }
    return ip === null
      ? findName(namePlan(host, pod))
      : findIp(ip, alias ? `${host} is ${ip} in hostAliases. ` : "")
  }

  async function findIp(ip: string, prefix: string): Promise<NameFound> {
    const { owners, finished, partly, unchecked } = await readIpOwner(
      api,
      connectionId,
      ip,
      [sender.namespace],
    )
    const gaps = [
      ...partly,
      ...unchecked.map(({ what, reason }) => `${what}: ${reason}`),
    ]
    const done = (
      state: "done" | "unknown",
      what: string,
      route: Route,
      reasons: string[] = [],
    ): NameFound => ({
      result: { state, text: `${prefix}${what}`, reasons },
      items: [],
      route,
    })
    const service = owners.find(({ kind }) => kind.kind === SERVICE_KIND.kind)
    if (service) {
      const namespace = service.namespace ?? ""
      const label = `${namespace}/${service.name}`
      const read = await readService(namespace, service.name)
      if (read.state !== "read")
        return done(
          "unknown",
          `${ip} belongs to Service ${label}`,
          {
            kind: "none",
            reason: "The Service could not be read",
          },
          [read.state === "unknown" ? read.reason : "It was not found."],
        )
      const cluster = service.matched.includes("Cluster IP")
      const found = done(
        cluster ? "done" : "unknown",
        `${ip} is the ${service.matched.join(", ")} of Service ${label}`,
        { kind: "service", namespace, name: service.name, object: read.object },
        cluster
          ? []
          : [
              "Whether a pod reaches this IP directly or through the load balancer depends on the cluster.",
            ],
      )
      return {
        ...found,
        items: [
          resourceItem("Service", { namespace, name: service.name }, GROUNDS),
        ],
      }
    }
    const own = owners.find(
      ({ kind, matched }) =>
        kind.kind === POD_KIND.kind && matched.includes("Pod IP"),
    )
    if (own)
      return done(
        "done",
        `${ip} is the IP of pod ${own.namespace}/${own.name}`,
        {
          kind: "pod",
          namespace: own.namespace ?? "",
          name: own.name,
          readyKnown: false,
        },
      )
    if (owners.length > 0)
      return done("unknown", `${ip} is the IP of a node`, {
        kind: "none",
        reason: "What answers on a node's address can't be checked",
      })
    return done(
      "unknown",
      `No running Pod, Service, or Node ${gaps.length > 0 ? "that could be read " : ""}has the IP ${ip}, so it may be outside the cluster`,
      { kind: "external", sure: gaps.length === 0 },
      [
        ...finished.map(
          ({ namespace, name }) =>
            `Finished pod ${namespace}/${name} had this IP.`,
        ),
        ...gaps,
      ],
    )
  }

  async function findName(plan: NamePlan): Promise<NameFound> {
    const { candidates, internal, writtenNamespace } = plan
    // Unread candidates and near-miss candidates
    const unread: string[] = []
    const near: string[] = []
    // Reasons of candidates that, even though unread, do not change the result of the found Service
    const aside: string[] = []
    // Out-of-cluster search domains that are looked up first but cannot be checked
    const before: string[] = []
    let skipped = false
    for (const { ref, searched, outside, unlikely } of candidates) {
      if (ref === null) {
        skipped ||= !searched
        if (outside) before.push(outside)
        continue
      }
      const route = await lookUp(ref, unlikely ? aside : unread)
      if (!route) continue
      const { namespace, service, hostname } = ref
      const doubts = [
        ...unread,
        ...before.map(
          (domain) =>
            `${host}.${domain} is tried first, because of dnsConfig. Whether it exists was not checked.`,
        ),
        ...(plan.resolver === "node"
          ? [
              "This pod uses the DNS settings of its node, which can't be read. The next steps assume that the cluster DNS answers.",
            ]
          : []),
        ...(plan.resolver === "custom" && !(await usesClusterDns(plan))
          ? [
              `dnsPolicy is None and the nameservers are ${plan.nameservers.join(", ") || "not set"}. They are not known to be the cluster DNS.`,
            ]
          : []),
        ...(plan.domainUnsure
          ? [
              `The cluster domain can't be read. This name works only if it is ${plan.domain}.`,
            ]
          : []),
        // The name as written is looked up first. musl's resolver does not try search domains after
        // that.
        ...(skipped
          ? [
              `With ndots:${plan.ndots}, the name is tried as written first. Some images (musl, such as Alpine) then do not try the search domains.`,
            ]
          : []),
      ]
      return {
        result: {
          state: doubts.length > 0 ? "unknown" : "done",
          text: hostname
            ? `${hostname} is an endpoint of this Service`
            : `Found in namespace ${namespace}`,
          reasons: [
            ...doubts,
            ...aside.map(
              (reason) =>
                `${reason}. This matters only if there is a namespace named svc.`,
            ),
          ],
        },
        items: [resourceItem("Service", { namespace, name: service }, GROUNDS)],
        route,
      }
    }
    unread.push(...aside)
    // It might resolve with an out-of-cluster search domain of dnsConfig. If there is one, do not
    // assert that it does not exist.
    const outside = candidates.flatMap((entry) => entry.outside || [])
    const missing = (
      state: "failed" | "unknown",
      text: string,
      reasons: string[],
    ): NameFound => ({
      result: {
        state: outside.length > 0 ? "unknown" : state,
        text,
        reasons: [
          ...reasons,
          ...outside.map(
            (domain) =>
              `Whether ${host}.${domain} exists was not checked. dnsConfig sets the search domain ${domain}.`,
          ),
        ],
      },
      items: [],
      route:
        unread.length === 0 &&
        (outside.length > 0 || (state === "unknown" && !internal))
          ? { kind: "external", sure: true }
          : { kind: "none", reason: "Depends on the name" },
    })
    if (unread.length > 0)
      return missing("unknown", "The name could not be decided", unread)
    if (plan.resolver !== "cluster")
      return missing("unknown", `No Service in the cluster matches ${host}`, [
        ...near,
        plan.resolver === "node"
          ? "This pod uses the DNS settings of its node, which can't be read."
          : "dnsPolicy is None, so only the DNS settings of this pod are used.",
      ])
    if (internal || near.length > 0)
      return missing(
        plan.domainUnsure ? "unknown" : "failed",
        near.length > 0
          ? `No ready endpoint has the name ${host}`
          : `No Service matches ${host}`,
        [
          ...near,
          ...(plan.domainUnsure
            ? [`The cluster domain can't be read. ${plan.domain} was assumed.`]
            : []),
          UNSEARCHED,
        ],
      )
    if (writtenNamespace === "")
      return missing("unknown", `${host} is a name outside the cluster`, [])
    const namespace = await sendAlways(
      `get Namespace ${writtenNamespace}`,
      () =>
        api.readObject(
          connectionId,
          { kind: NAMESPACE_KIND, namespace: null, name: writtenNamespace },
          ["metadata/name"],
        ),
    )
    if (namespace.kind === "read")
      return missing(
        "failed",
        `Namespace ${writtenNamespace} has no Service that matches ${host}`,
        [UNSEARCHED],
      )
    return missing("unknown", `${host} looks like a name outside the cluster`, [
      namespace.code === 404
        ? `There is no namespace ${writtenNamespace}.`
        : `Namespace ${writtenNamespace}: ${namespace.error}`,
    ])

    // Why it could not be read is added to problems
    async function lookUp(
      { namespace, service, hostname }: ServiceName,
      problems: string[],
    ): Promise<Route | null> {
      const read = await readService(namespace, service)
      if (read.state === "missing") return null
      if (read.state === "unknown") {
        problems.push(`Service ${namespace}/${service}: ${read.reason}`)
        return null
      }
      if (hostname === "")
        return {
          kind: "service",
          namespace,
          name: service,
          object: read.object,
        }
      const { slices, slicesError } = await endpointsOf(read.object)
      if (!slices || slices.truncated) {
        problems.push(
          `EndpointSlices of ${namespace}/${service}: ${slicesError || cappedNote("EndpointSlices")}`,
        )
        return null
      }
      const endpoint = endpointNamed(hostname, slices.items)
      if (endpoint?.ready && endpoint.pod)
        return { kind: "pod", namespace, name: endpoint.pod, readyKnown: true }
      near.push(
        endpoint
          ? `${hostname} of Service ${namespace}/${service} is not ready, so its name is not published.`
          : `Service ${namespace}/${service} has no endpoint named ${hostname}.`,
      )
      return null
    }
  }

  // Whether the DNS written in dnsConfig is the cluster's DNS Service
  async function usesClusterDns({ nameservers }: NamePlan) {
    const service = await findDns()
    return (
      typeof service === "object" &&
      clusterIpsOf(service.object).some((ip) => nameservers.includes(ip))
    )
  }

  // The cluster's DNS Service. If not found, the text of the reason.
  function findDns() {
    dnsService ??= readDnsService()
    return dnsService
  }

  async function readDnsService() {
    const reads = await Promise.all(
      DNS_NAMESPACES.map((namespace) =>
        sendAlways(`list Service ${namespace}`, () =>
          api.readObjects(connectionId, SERVICE_KIND, {
            namespace,
            fields: ["metadata/labels", "spec"],
          }),
        ),
      ),
    )
    const rows = reads.flatMap((read) =>
      read.kind === "read" ? read.table.rows : [],
    )
    const service = findDnsService(
      rows.map(({ name, namespace, object }) => ({
        name,
        namespace: namespace ?? "",
        labels: labelsOf(record(record(object).metadata).labels),
        object,
      })),
    )
    if (service) return service
    const refused = reads.find((read) => read.kind === "refused")
    return refused?.kind === "refused" ? refused.error : "no DNS Service found"
  }

  // Read only for names that use cluster DNS
  async function readDns(): Promise<{
    read: DnsRead | null
    notes: string[]
  } | null> {
    if (normalIp(hostAliasIp(host, pod) || host) || host === "localhost")
      return null
    const plan = namePlan(host, pod)
    if (
      plan.resolver === "node" ||
      (plan.resolver === "custom" && !(await usesClusterDns(plan)))
    )
      return null
    const skipped = (reason: string) => ({
      read: null,
      notes: [`Traffic to the DNS Service was not checked: ${reason}`],
    })
    const service = await findDns()
    if (typeof service === "string") return skipped(service)
    const { spec } = record(service.object)
    const selector = labelsOf(record(spec).selector)
    // For a Service without a selector, the Pods behind it are unknown
    if (selectorQuery(selector) === "")
      return skipped(`${service.namespace}/${service.name} has no selector`)
    const pods = await sendAlways(`list Pod ${service.namespace}`, () =>
      api.readObjects(connectionId, POD_KIND, {
        namespace: service.namespace,
        labelSelector: selectorQuery(selector),
        fields: SERVICE_POD_FIELDS,
      }),
    )
    if (pods.kind === "refused") return skipped(pods.error)
    return {
      read: {
        namespace: service.namespace,
        name: service.name,
        clusterIPs: clusterIpsOf(service.object),
        ports: servicePortsOf(spec),
        pods: pods.table.rows
          .filter(
            ({ object }) =>
              text(record(record(object).status).phase) === "Running",
          )
          .map(podOfRow),
      },
      notes: [],
    }
  }

  async function readPolicies(all: readonly string[]): Promise<PolicyReads> {
    const names = [...new Set(all)]
    const reads = await Promise.all(
      names.map(async (namespace) => {
        const [policies, labels] = await Promise.all([
          sendAlways(`list NetworkPolicy ${namespace}`, () =>
            api.readObjects(connectionId, NETWORK_POLICY_KIND, {
              namespace,
              fields: ["spec"],
            }),
          ),
          sendAlways(`get Namespace ${namespace}`, () =>
            api.readObject(
              connectionId,
              { kind: NAMESPACE_KIND, namespace: null, name: namespace },
              ["metadata/labels"],
            ),
          ),
        ])
        return { namespace, policies, labels }
      }),
    )
    return {
      context: policyContext(
        reads.flatMap(({ policies }) =>
          policies.kind === "read"
            ? policies.table.rows.map(
                ({ name, namespace, object }): PolicySource => ({
                  metadata: { name, namespace: namespace ?? undefined },
                  spec: record(object).spec,
                }),
              )
            : [],
        ),
        // Namespaces whose labels could not be read are not passed. Rules selecting by label become
        // "undeterminable".
        reads.flatMap(({ namespace, labels }) =>
          labels.kind === "read"
            ? [
                {
                  metadata: {
                    name: namespace,
                    labels: labelsOf(
                      record(record(labels.object).metadata).labels,
                    ),
                  },
                },
              ]
            : [],
        ),
      ),
      unread: reads.flatMap<PolicyReads["unread"][number]>(
        ({ namespace, policies }) =>
          policies.kind === "refused"
            ? [{ namespace, reason: policies.error, partial: false }]
            : policies.table.truncated
              ? [
                  {
                    namespace,
                    reason: cappedNote("NetworkPolicies"),
                    partial: true,
                  },
                ]
              : [],
      ),
    }
  }
}
