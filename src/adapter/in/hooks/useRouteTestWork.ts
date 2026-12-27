import { useEffect, useRef, useState } from "react"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import { readEndpoints } from "@/adapter/in/hooks/service-backend"
import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import { useRead } from "@/adapter/in/hooks/useRead"
import { hostPort } from "@/domain/connection-test"
import { errorMessage } from "@/domain/error-text"
import {
  attachableListeners,
  GATEWAY_KIND,
  HTTP_ROUTE_KIND,
  routeOf,
} from "@/domain/gateway-api"
import { uidOf } from "@/domain/overview"
import { INGRESS_KIND, isSameKind, SERVICE_KIND } from "@/domain/resource"
import {
  DEFAULT_ROUTE_PORTS,
  type EntryCertificate,
  entryAddresses,
  type RouteBackend,
  type RouteOutcome,
  type RouteScheme,
  type RouteVia,
  requestText,
  routeBackends,
  routeProblem,
  routeResult,
} from "@/domain/route-test"
import {
  addressesOfPort,
  ENDPOINT_SLICE,
  serviceOf,
} from "@/domain/service-endpoints"
import type { TestRow } from "@/domain/test-row"
import type { ReadOutcome } from "@/port/cluster-api"

// Route to test, passed from the route row.
export interface RouteTestStart {
  // null when it cannot be decided without reading the Gateway.
  scheme: RouteScheme | null
  host: string
  path: string
  // Target of an Ingress row. null for HTTPRoute, since it is chosen from the path.
  backend: RouteBackend | null
  // Parent Gateway of an HTTPRoute row. null for Ingress.
  parent: {
    kind: string
    namespace: string
    name: string
    section: string
    port: number | null
  } | null
}

// Number of target Services read at once.
const MAX_BACKENDS = 5

export interface TestPod {
  key: string
  namespace: string
  name: string
  uid: string
  port: number
  service: string
  ready: boolean
}

interface Reads {
  addresses: string[]
  listeners: { scheme: RouteScheme; port: number }[]
  pods: TestPod[]
  // What could not be read, and what has no destination.
  notes: string[]
}

export interface RouteTestWork extends DetailWorkFrame {
  reading: boolean
  scheme: RouteScheme
  onSchemeChange: (scheme: RouteScheme) => void
  host: string
  onHostChange: (host: string) => void
  path: string
  onPathChange: (path: string) => void
  address: string
  addresses: string[]
  onAddressChange: (address: string) => void
  port: string
  onPortChange: (port: string) => void
  pods: TestPod[]
  // Empty if not sending.
  pod: string
  onPodChange: (key: string) => void
  notes: string[]
  // Request text to send. All shown before sending.
  plan: { key: string; request: string; to: string }[]
  rows: TestRow[] | null
  answers: {
    key: string
    title: string
    headers: { name: string; value: string | null }[]
  }[]
  certificate: EntryCertificate | null
  sending: boolean
  // Reason it cannot send. null if it can.
  blocked: string | null
  onSend: () => void
  onCancel: () => void
}

const NOTHING = {
  scheme: null as RouteScheme | null,
  host: null as string | null,
  path: null as string | null,
  address: null as string | null,
  port: null as string | null,
  pod: null as string | null,
  rows: null as TestRow[] | null,
  outcomes: {} as Record<string, RouteOutcome>,
  sending: false,
}

const ENTRY = "entry"
const POD = "pod"
const STEPS: Record<string, string> = {
  [ENTRY]: "Through the entry point",
  [POD]: "Straight to the pod",
}

// Work screen "Test route". Sends one GET each to one route of an Ingress or HTTPRoute in two ways:
// from the entry point and directly to the Pod. Reads the entry address and target Pods when
// opened, and sends only when pressed.
export function useRouteTestWork(
  context: DetailWorkContext,
): RouteTestWork | null {
  const {
    api,
    connectionId,
    connectionName,
    target,
    object,
    active,
    kinds,
    kindList,
    brief,
    routeTest: start,
  } = context
  const isOpen = context.open === "routeTest"
  const uid = uidOf(object)
  const isIngress = isSameKind(target.kind, INGRESS_KIND)
  const applies =
    isIngress ||
    (target.kind.group === HTTP_ROUTE_KIND.group &&
      target.kind.kind === HTTP_ROUTE_KIND.kind)
  const [held, setHeld] = useState<RouteTestStart | null>(null)
  const [state, setState] = useState(NOTHING)
  if (held !== start) {
    setHeld(start)
    setState(NOTHING)
  }
  const change = (next: Partial<typeof NOTHING>) =>
    setState((now) => ({ ...now, ...next }))
  const slice = listedKind(kinds, kindList, ENDPOINT_SLICE)
  const gateway = listedKind(kinds, kindList, GATEWAY_KIND)
  // The target is chosen by the path at the time the row was opened. Not re-read per keystroke.
  const backends = !start
    ? []
    : start.backend
      ? [start.backend]
      : routeBackends(object, start.path)

  const readEntry = async (): Promise<
    Pick<Reads, "addresses" | "listeners" | "notes">
  > => {
    const parent = start?.parent
    if (!parent)
      return { addresses: entryAddresses(object), listeners: [], notes: [] }
    const nothing = (note: string) => ({
      addresses: [],
      listeners: [],
      notes: [`${note} Enter the address of the entry point.`],
    })
    if (parent.kind !== GATEWAY_KIND.kind || !gateway.kind)
      return nothing(
        `The address of ${parent.kind} ${parent.name} is not read by this app.`,
      )
    const read = await api.readObject(connectionId, {
      kind: gateway.kind,
      namespace: parent.namespace,
      name: parent.name,
    })
    if (read.kind === "refused")
      return nothing(
        `Gateway ${parent.name} could not be read: ${brief(read.error)}`,
      )
    const route = routeOf(object)
    const line = route.parents.find(
      ({ ref }) =>
        ref.name === parent.name &&
        ref.namespace === parent.namespace &&
        ref.section === parent.section &&
        ref.port === parent.port,
    )
    const found = line
      ? attachableListeners(route, line, read.object)
      : { sure: [], undecided: [] }
    return {
      addresses: entryAddresses(read.object),
      listeners: [...found.sure, ...found.undecided].flatMap(
        ({ port, protocol }) =>
          port === null
            ? []
            : [
                {
                  scheme: protocol === "HTTPS" ? ("https" as const) : "http",
                  port,
                },
              ],
      ),
      notes: [],
    }
  }

  const readPods = async (
    backend: RouteBackend,
  ): Promise<Pick<Reads, "pods" | "notes">> => {
    const { namespace, service: name } = backend
    const failed = (reason: string) => ({
      pods: [],
      notes: [`The pods of Service ${name} could not be read: ${reason}`],
    })
    const read = await api.readObject(connectionId, {
      kind: SERVICE_KIND,
      namespace,
      name,
    })
    if (read.kind === "refused")
      return read.code === 404
        ? { pods: [], notes: [`There is no Service ${name} in ${namespace}.`] }
        : failed(brief(read.error))
    const service = serviceOf(read.object)
    const port = service.ports.find(
      (entry) =>
        entry.port === backend.port ||
        (entry.name !== "" && entry.name === backend.port),
    )
    if (!port)
      return {
        pods: [],
        notes: [
          `Service ${name} has no port ${backend.port ?? "for this route"}.`,
        ],
      }
    const { slices, slicesError } = await readEndpoints(
      api,
      (_, send) => send(),
      connectionId,
      { kind: slice.kind, error: slice.error },
      service,
      { withPods: false },
    )
    if (!slices) return failed(brief(slicesError))
    const pods = addressesOfPort(port, slices.items)
      .filter(({ uid }) => uid !== "")
      .map(({ name, uid, port, ready }) => ({
        key: `${uid}:${port}`,
        namespace,
        name,
        uid,
        port,
        service: service.name,
        ready,
      }))
    return {
      pods,
      notes:
        pods.length > 0
          ? []
          : [`Service ${name} has no pod on port ${port.port}.`],
    }
  }

  const reads = useRead(
    applies && isOpen && start
      ? async (): Promise<ReadOutcome<{ reads: Reads }>> => {
          const [entry, ...found] = (
            await settleLimited<Partial<Reads>>([
              readEntry,
              ...backends
                .slice(0, MAX_BACKENDS)
                .map((backend) => () => readPods(backend)),
            ])
          ).map((settled) =>
            settled.status === "fulfilled"
              ? settled.value
              : { notes: [brief(errorMessage(settled.reason))] },
          )
          const pods = found.flatMap(({ pods }) => pods ?? [])
          return {
            kind: "read",
            readAt: Date.now(),
            reads: {
              addresses: entry.addresses ?? [],
              listeners: entry.listeners ?? [],
              // With dual stack, the same Pod is listed twice.
              pods: pods
                .filter(
                  ({ key }, at) =>
                    pods.findIndex((pod) => pod.key === key) === at,
                )
                .sort((a, b) => Number(b.ready) - Number(a.ready)),
              notes: [
                ...(entry.notes ?? []),
                ...found.flatMap(({ notes }) => notes ?? []),
                ...(backends.length === 0
                  ? ["This route has no Service behind it."]
                  : backends.length > MAX_BACKENDS
                    ? [
                        `Only ${MAX_BACKENDS} of ${backends.length} Services behind this route were read.`,
                      ]
                    : []),
              ],
            },
          }
        }
      : null,
    {
      key: JSON.stringify([connectionId, uid, start]),
      every: "open",
      active: active && !slice.waiting && !gateway.waiting,
    },
  )

  const current = useRef<AbortController | null>(null)
  const stop = () => {
    current.current?.abort()
    current.current = null
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: stops on switching to another route too, the same as on unmount
  useEffect(() => stop, [start])
  if (!applies || !start) return null

  const value = reads.value?.reads ?? null
  const scheme =
    state.scheme ??
    start.scheme ??
    // If both are accepted, uses https over http, which is often only a redirect.
    (value?.listeners.some(({ scheme }) => scheme === "https")
      ? "https"
      : "http")
  const host = state.host ?? start.host
  const path = state.path ?? start.path
  const address = (state.address ?? value?.addresses[0] ?? "").trim()
  const port =
    state.port ??
    String(
      value?.listeners.find((listener) => listener.scheme === scheme)?.port ??
        DEFAULT_ROUTE_PORTS[scheme],
    )
  const portNumber =
    /^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535
      ? Number(port)
      : null
  const pods = value?.pods ?? []
  const pod =
    state.pod === ""
      ? undefined
      : (pods.find(({ key }) => key === state.pod) ?? pods[0])
  const request = { scheme, host: host.trim(), path: path.trim() }
  const problem = routeProblem(request, address, portNumber)
  const legs: { key: string; via: RouteVia; request: string; to: string }[] =
    problem !== ""
      ? []
      : [
          ...(address !== "" && portNumber !== null
            ? [
                {
                  key: ENTRY,
                  via: { kind: "entry" as const, address, port: portNumber },
                  request: requestText(request, portNumber),
                  to: `${hostPort(address, portNumber)}, from this computer`,
                },
              ]
            : []),
          ...(pod
            ? [
                {
                  key: POD,
                  via: {
                    kind: "pod" as const,
                    namespace: pod.namespace,
                    pod: pod.name,
                    uid: pod.uid,
                    port: pod.port,
                  },
                  request: requestText(
                    { ...request, scheme: "http" },
                    DEFAULT_ROUTE_PORTS.http,
                  ),
                  to: `pod ${pod.name}:${pod.port}, through the API server`,
                },
              ]
            : []),
        ]
  const blocked = state.sending
    ? "The requests are being sent"
    : reads.loading
      ? "The entry point and the pods are being read"
      : problem ||
        (legs.length === 0 ? "Choose an entry point or a pod first" : null)

  const send = async () => {
    if (blocked !== null) return
    const controller = new AbortController()
    const { signal } = controller
    current.current = controller
    change({
      sending: true,
      outcomes: {},
      rows: legs.map(({ key, to }) => ({
        key,
        step: STEPS[key],
        to,
        state: "running",
        result: "",
        ms: null,
        evidence: [],
      })),
    })
    await Promise.all(
      legs.map(async ({ key, via }) => {
        const outcome = await api
          .testRoute(connectionId, connectionName, request, via, signal)
          .catch(
            (cause): RouteOutcome => ({
              kind: "failed",
              error: errorMessage(cause),
            }),
          )
        if (current.current !== controller) return
        const result = outcome
          ? routeResult(outcome)
          : {
              state: "notRun" as const,
              result: "Cancelled",
              ms: null,
              evidence: ["The request may already have been sent."],
            }
        setState((now) => ({
          ...now,
          outcomes: outcome
            ? { ...now.outcomes, [key]: outcome }
            : now.outcomes,
          rows:
            now.rows?.map((row) =>
              row.key === key
                ? { ...row, ...result, evidence: result.evidence.map(brief) }
                : row,
            ) ?? null,
        }))
      }),
    )
    if (current.current !== controller) return
    current.current = null
    change({ sending: false })
  }

  // When rewritten, the previous result is not shown as the current destination's result.
  const edit = (next: Partial<typeof NOTHING>) => {
    if (!state.sending) change({ ...next, rows: null, outcomes: {} })
  }
  const entry = state.outcomes[ENTRY]
  return {
    title: "Test route",
    // Values written are not something lost, even if not sent.
    dirty: false,
    discard: () => {
      stop()
      setState(NOTHING)
    },
    reading: reads.loading,
    scheme,
    onSchemeChange: (scheme) => edit({ scheme, port: null }),
    host,
    onHostChange: (host) => edit({ host }),
    path,
    onPathChange: (path) => edit({ path }),
    address,
    addresses: value?.addresses ?? [],
    onAddressChange: (address) => edit({ address }),
    port,
    onPortChange: (port) => edit({ port }),
    pods,
    pod: pod?.key ?? "",
    onPodChange: (pod) => edit({ pod }),
    notes: [
      ...(value?.notes ?? []),
      ...(value && !start.parent && value.addresses.length === 0
        ? [
            "The Ingress has no address in its status. Enter the address of the entry point.",
          ]
        : []),
      ...(reads.error ? [brief(reads.error)] : []),
    ],
    plan: legs.map(({ key, request, to }) => ({ key, request, to })),
    rows: state.rows,
    answers: [ENTRY, POD].flatMap((key) => {
      const outcome = state.outcomes[key]
      return outcome?.kind === "answered"
        ? [{ key, title: STEPS[key], headers: outcome.headers }]
        : []
    }),
    certificate: entry?.kind === "answered" ? entry.certificate : null,
    sending: state.sending,
    blocked,
    onSend: () => void send(),
    onCancel: () => current.current?.abort(),
  }
}
