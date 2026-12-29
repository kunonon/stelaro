import { useMemo } from "react"
import {
  type KindListState,
  kindReadError,
} from "@/adapter/in/hooks/useManagedBy"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  GATEWAY_API_GROUP,
  GATEWAY_KIND,
  HTTP_ROUTE_KIND,
  LISTENER_SET_KIND,
} from "@/domain/gateway-api"
import {
  GATEWAY_FIELDS,
  INGRESS_FIELDS,
  LISTENER_SET_FIELDS,
  publishedHosts,
  ROUTE_FIELDS,
  SERVICE_FIELDS,
} from "@/domain/published-hosts"
import {
  cappedNote,
  notAllowedNote,
  singleNamespaceHint,
  unreadNote,
} from "@/domain/read-note"
import {
  INGRESS_KIND,
  type ResourceKind,
  SERVICE_KIND,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

export interface HostsNote {
  id: string
  tone: "failed" | "warning" | "muted"
  text: string
}

interface Reading {
  api: Pick<ClusterApi, "readObjects">
  connectionId: string
  // Whether it is on screen. What was requested while hidden is read only once when shown.
  active: boolean
  // Namespace to read. null means all.
  scope: string | null
  // Count that triggers a re-read when it advances (reconnects and resource changes in this tab).
  reloads: number
}

// List of published hosts. Reads each kind once, only when opened, when the scope changes and when
// asked. Whether Gateway API exists is decided by the list of kinds the tab read, and absent kinds
// are not requested. Even if a kind cannot be read, rows of other kinds are shown, and what is
// missing goes into notes.
export function usePublishedHosts({
  kinds,
  kindList,
  brief,
  ...reading
}: Reading & {
  kinds: readonly ResourceKind[]
  kindList: KindListState
  brief: (reason: string) => string
}) {
  const { scope } = reading
  const found = ({ group, kind }: ResourceKind) =>
    kinds.find((other) => other.group === group && other.kind === kind) ?? null
  const ingresses = useKindList(
    reading,
    INGRESS_KIND,
    "Ingresses",
    INGRESS_FIELDS,
  )
  const routes = useKindList(
    reading,
    found(HTTP_ROUTE_KIND),
    "HTTPRoutes",
    ROUTE_FIELDS,
  )
  const gateways = useKindList(
    reading,
    found(GATEWAY_KIND),
    "Gateways",
    GATEWAY_FIELDS,
  )
  const listenerSets = useKindList(
    reading,
    found(LISTENER_SET_KIND),
    "ListenerSets",
    LISTENER_SET_FIELDS,
  )
  const services = useKindList(
    reading,
    SERVICE_KIND,
    "Services",
    SERVICE_FIELDS,
  )
  const lists = [ingresses, routes, gateways, listenerSets, services]

  // While checking whether Gateway API exists, and until the first read finishes, no rows are shown
  // (so a host is not seen changing from "not read").
  const checking = kindList.unread && !kindList.error
  const pending = checking || lists.some((list) => list.pending)
  const partial = JSON.stringify([gateways.partial, listenerSets.partial])
  // biome-ignore lint/correctness/useExhaustiveDependencies: partial lines up the two values read below
  const { hosts, outside } = useMemo(() => {
    if (pending) return { hosts: null, outside: false }
    // Whether a parent outside the scope was looked up. Reported separately from parents that could
    // not be read.
    let outside = false
    const hosts = publishedHosts({
      ingresses: ingresses.items,
      routes: routes.items,
      gateways: gateways.items,
      listenerSets: listenerSets.items,
      services: services.items,
      unread: (kind, namespace) => {
        if (scope !== null && namespace !== scope) {
          outside = true
          return true
        }
        return (kind === GATEWAY_KIND.kind ? gateways : listenerSets).partial
      },
    })
    return { hosts, outside }
  }, [
    pending,
    ingresses.items,
    routes.items,
    gateways.items,
    listenerSets.items,
    services.items,
    partial,
    scope,
  ])

  const refused = lists.filter(({ error, code }) => error && code === 403)
  // If the list of kinds cannot be read, it is also unknown whether Gateway API exists.
  const gatewayError = checking
    ? null
    : kindReadError(kindList, GATEWAY_API_GROUP)
  const notes: HostsNote[] = [
    ...lists.flatMap(({ what, error, code }): HostsNote[] =>
      error && code !== 403
        ? [
            {
              id: what,
              tone: "failed",
              text: unreadNote(what, brief(error)),
            },
          ]
        : [],
    ),
    ...(refused.length > 0
      ? [
          {
            id: "refused",
            tone: "muted" as const,
            text: `${notAllowedNote(refused.map(({ what }) => what))} The cluster said: ${brief(refused[0].error)}${scope === null ? ` ${singleNamespaceHint}` : ""}`,
          },
        ]
      : []),
    ...(gatewayError !== null && routes.items.length === 0
      ? [
          {
            id: "gateway-api",
            tone: "failed" as const,
            text: `Could not check for Gateway API, so hosts of HTTPRoutes may be missing: ${brief(gatewayError)}`,
          },
        ]
      : []),
    ...lists.flatMap(({ what, truncated }): HostsNote[] =>
      truncated
        ? [{ id: `${what}-capped`, tone: "warning", text: cappedNote(what) }]
        : [],
    ),
  ]
  const times = lists.flatMap(({ readAt }) => (readAt === null ? [] : [readAt]))
  return {
    hosts,
    notes: [
      ...notes,
      // A Gateway outside the scope is not unreadable; it is just not read.
      ...(outside
        ? [
            {
              id: "scope",
              tone: "muted" as const,
              text: `Gateways outside ${scope} are not loaded, so some hosts, addresses, and links are missing.`,
            },
          ]
        : []),
    ],
    // Whether something is unread. Decides whether absence can be asserted.
    partial: notes.length > 0,
    loading: pending || lists.some(({ loading }) => loading),
    // Time of the oldest read.
    readAt: times.length > 0 ? Math.min(...times) : null,
    refresh: () => {
      for (const list of lists) list.refresh()
    },
  }
}

const NONE: readonly unknown[] = []

// List of one kind. A kind not in the cluster (kind is null) is not read.
function useKindList(
  { api, connectionId, active, scope, reloads }: Reading,
  kind: ResourceKind | null,
  what: string,
  fields: readonly string[],
) {
  const { value, readAt, error, code, loading, refresh } = useRead(
    kind
      ? () =>
          api.readObjects(connectionId, kind, {
            namespace: scope ?? undefined,
            fields,
          })
      : null,
    {
      key: JSON.stringify([connectionId, scope]),
      every: "open",
      active,
      reloads,
    },
  )
  // If a re-read fails, the previous value is not presented as current.
  const table = error ? undefined : value?.table
  const items = useMemo(
    () => table?.rows.map((row) => row.object) ?? NONE,
    [table],
  )
  const truncated = table?.truncated ?? false
  return {
    what,
    items,
    readAt: error ? null : readAt,
    error,
    code,
    loading,
    truncated,
    // Whether not everything was read.
    partial: error !== "" || truncated,
    // Whether it has never finished reading.
    pending: kind !== null && value === null && error === "",
    refresh,
  }
}
