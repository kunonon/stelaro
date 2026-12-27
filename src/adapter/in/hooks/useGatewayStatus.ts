import { useMemo } from "react"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import {
  conditionOf,
  conditionReasons,
  crossNamespaceRefs,
  GATEWAY_API_GROUP,
  GATEWAY_KIND,
  type GatewayCondition,
  isAbnormal,
  isRefNotPermitted,
  LISTENER_SET_KIND,
  listenerLines,
  listenersReported,
  NO_CONTROLLER_STATUS,
  NOT_EVALUATED,
  type ParentRef,
  type RouteTarget,
  routeOf,
  routeTarget,
} from "@/domain/gateway-api"
import { uidOf } from "@/domain/overview"

// Status per parent of a Route, and per listener of a Gateway and ListenerSet. null for kinds
// outside the Gateway API and until the object is loaded. Decided only from the loaded object;
// sends no requests.
export function useGatewayStatus({
  object,
  target,
  openTool,
  openRouteTest,
}: DetailContext) {
  const { group, kind } = target.kind
  const status = useMemo(() => {
    if (group !== GATEWAY_API_GROUP || uidOf(object) === "") return null
    // Every Route, such as TLSRoute, has a status of the same shape.
    if (kind.endsWith("Route"))
      return {
        parents: parentsOf(object),
        listeners: null,
        refresh: undefined,
      }
    return kind === GATEWAY_KIND.kind || kind === LISTENER_SET_KIND.kind
      ? {
          parents: null,
          listeners: listenersOf(object),
          refresh: undefined,
        }
      : null
  }, [group, kind, object])
  return (
    status && {
      ...status,
      // Traces the URL sent to that route through the configuration from the entry point. The
      // scheme cannot be determined without reading the Gateway, so it is passed without one.
      trace: ({ host, path }: RouteTarget) =>
        openTool({ kind: "trace-url", url: `${host}${path}` }),
      // Opens the screen that tries the route by actually sending a GET through the parent Gateway.
      test: ({ host, path }: RouteTarget, parent: ParentRef) =>
        openRouteTest({
          scheme: null,
          host,
          path,
          backend: null,
          parent,
        }),
    }
  )
}

export type GatewayStatus = NonNullable<ReturnType<typeof useGatewayStatus>>
export type ParentsValue = NonNullable<GatewayStatus["parents"]>
export type ListenersValue = NonNullable<GatewayStatus["listeners"]>

const reasonsOf = (conditions: GatewayCondition[]) => [
  ...conditionReasons(conditions),
  ...(conditions.some(({ stale }) => stale) ? [NOT_EVALUATED] : []),
]

// References to other namespaces to list when a reference was not permitted. Which one was rejected
// cannot be determined from the status.
const refusedRefs = (
  object: unknown,
  lines: { conditions: GatewayCondition[] }[],
) =>
  lines.some(({ conditions }) => isRefNotPermitted(conditions))
    ? crossNamespaceRefs(object)
    : []

const problemText = (count: number, what: string) =>
  count === 0
    ? ""
    : `${count} ${what}${count === 1 ? " has" : "s have"} a problem`

function parentsOf(object: unknown) {
  const route = routeOf(object)
  const target = routeTarget(object)
  const rows = route.parents.map((line) => {
    const accepted = conditionOf(line.conditions, "Accepted")
    const resolvedRefs = conditionOf(line.conditions, "ResolvedRefs")
    return {
      ref: line.ref,
      accepted,
      resolvedRefs,
      problem: line.current && line.conditions.some(isAbnormal),
      reasons: [
        ...(line.current ? [] : ["Not in the spec anymore"]),
        ...(line.reported || !route.reported
          ? []
          : ["No status reported for this parent"]),
        ...reasonsOf(line.conditions),
      ],
      // Source of the URL sent to this route.
      target,
    }
  })
  return {
    rows,
    namespace: route.namespace,
    problem: problemText(
      rows.filter(({ problem }) => problem).length,
      "parent",
    ),
    note: route.reported ? "" : NO_CONTROLLER_STATUS,
    refs: refusedRefs(object, route.parents),
  }
}

function listenersOf(object: unknown) {
  const lines = listenerLines(object)
  const reported = listenersReported(object)
  // Whether it is working is decided by Programmed. For controllers that do not write it, decided
  // by whether it was accepted (Accepted). It can be working despite other abnormal Conditions, so
  // only their reasons are shown.
  const failing = (conditions: GatewayCondition[]) => {
    const decisive =
      conditionOf(conditions, "Programmed") ??
      conditionOf(conditions, "Accepted")
    return decisive ? decisive.status === "False" : conditions.some(isAbnormal)
  }
  const rows = lines.map((line) => ({
    ...line,
    problem: failing(line.conditions),
    reasons: [
      ...(line.reported || !reported
        ? []
        : ["No status reported for this listener"]),
      ...reasonsOf(line.conditions),
    ],
  }))
  return {
    rows,
    problem: problemText(
      rows.filter(({ problem }) => problem).length,
      "listener",
    ),
    note: reported ? "" : NO_CONTROLLER_STATUS,
    refs: refusedRefs(object, lines),
  }
}
