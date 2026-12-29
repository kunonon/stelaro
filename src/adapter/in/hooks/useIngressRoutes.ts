import { useMemo } from "react"
import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  type BackendRead,
  type BackendReads,
  backendServices,
  type IngressRoute,
  ingressRoutes,
  routeStatus,
} from "@/domain/ingress-routes"
import { uidOf } from "@/domain/overview"
import { cappedNote } from "@/domain/read-note"
import { INGRESS_KIND, isSameKind, SERVICE_KIND } from "@/domain/resource"
import {
  ENDPOINT_SLICE,
  ENDPOINT_SLICE_FIELDS,
  SERVICE_NAME_LABEL,
} from "@/domain/service-endpoints"
import type { ReadOutcome } from "@/port/cluster-api"

const SERVICE_FIELDS = [
  "metadata/name",
  "metadata/namespace",
  "spec/type",
  "spec/ports",
  "spec/externalName",
]

// Number of Services listed in one label selector. Names are at most 63 characters, so this fits
// within the URL length.
const NAMES_PER_LIST = 50

// Routes of an Ingress, with their backend Services and endpoint counts. null for non-Ingress kinds
// and until the object is loaded. Backends are read only once, when opened and when the set of
// backend Services changes.
export function useIngressRoutes({
  api,
  connectionId,
  target,
  object,
  kinds,
  kindList,
  live,
  reconnects,
  refusals,
  isOpen,
  brief,
  openTool,
  openRouteTest,
}: DetailContext) {
  const uid = uidOf(object)
  const isIngress = isSameKind(target.kind, INGRESS_KIND) && uid !== ""
  const routes = useMemo(
    () => (isIngress ? ingressRoutes(object) : []),
    [isIngress, object],
  )
  const names = useMemo(() => backendServices(routes), [routes])
  const slice = listedKind(kinds, kindList, ENDPOINT_SLICE)
  const { namespace } = target

  const open = isOpen("routes", true)

  const readBackends = async (
    namespace: string,
  ): Promise<ReadOutcome<{ reads: BackendReads }>> => {
    const send = heldRefusals(refusals, reconnects)
    const services = new Map<string, BackendRead>()
    const readService = async (name: string) => {
      const read = await send(`get Service ${namespace} ${name}`, () =>
        api.readObject(
          connectionId,
          { kind: SERVICE_KIND, namespace, name },
          SERVICE_FIELDS,
        ),
      )
      services.set(
        name,
        read.kind === "read"
          ? { kind: "read", service: read.object }
          : read.code === 404
            ? { kind: "missing" }
            : { kind: "unread", reason: read.error },
      )
    }
    const items: unknown[] = []
    let reason = slice.error
    let truncated = false
    const { kind } = slice
    const lists = kind
      ? Array.from(
          { length: Math.ceil(names.length / NAMES_PER_LIST) },
          (_, at) => async () => {
            const some = names.slice(
              at * NAMES_PER_LIST,
              (at + 1) * NAMES_PER_LIST,
            )
            const read = await send(listOf(kind, namespace), () =>
              api.readObjects(connectionId, kind, {
                namespace,
                labelSelector: `${SERVICE_NAME_LABEL} in (${some.join(",")})`,
                fields: ENDPOINT_SLICE_FIELDS,
              }),
            )
            if (read.kind === "refused") reason = read.error
            else {
              items.push(...read.table.rows.map((row) => row.object))
              truncated ||= read.table.truncated
            }
          },
        )
      : []
    await settleLimited([
      ...names.map((name) => () => readService(name)),
      ...lists,
    ])
    return {
      kind: "read",
      readAt: Date.now(),
      reads: { services, slices: reason ? { reason } : { items, truncated } },
    }
  }

  const { value, readAt, refresh } = useRead(
    names.length > 0 && namespace !== null && !slice.waiting && open
      ? () => readBackends(namespace)
      : null,
    {
      key: JSON.stringify([connectionId, uid, names, slice.kind, slice.error]),
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  if (!isIngress || routes.length === 0) return null
  // The read time is not shown while closed, so a previously read status is not presented as the
  // current one.
  const reads = open ? (value?.reads ?? null) : null
  const rows = routes.map((route) => {
    const status = routeStatus(route.backend, reads)
    return {
      ...route,
      namespace,
      status: status?.reason
        ? { ...status, reason: brief(status.reason) }
        : status,
    }
  })
  const problems = rows.filter(({ status }) => status?.problem).length
  return {
    rows,
    problem:
      problems > 0
        ? `${problems} ${problems === 1 ? "route has" : "routes have"} a problem`
        : "",
    note:
      reads && "truncated" in reads.slices && reads.slices.truncated
        ? cappedNote("EndpointSlices")
        : "",
    readAt,
    // Traces the URL sent to that route through the configuration from the entry point.
    trace: ({ scheme, host, path }: NonNullable<IngressRoute["target"]>) =>
      openTool({ kind: "trace-url", url: `${scheme}://${host}${path}` }),
    // Opens the screen that tries the route by actually sending a GET.
    test: ({ target, backend }: IngressRoute) =>
      target &&
      openRouteTest({
        ...target,
        backend: {
          namespace: namespace ?? "",
          service: backend?.service ?? "",
          port: backend?.port ?? null,
        },
        parent: null,
      }),
    refresh: () => {
      refusals.clear()
      refresh()
    },
  }
}

export type RoutesSectionValue = NonNullable<
  ReturnType<typeof useIngressRoutes>
>
