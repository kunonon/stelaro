import { useEffect, useMemo, useRef, useState } from "react"
import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import { uidOf } from "@/domain/overview"
import {
  isSameKind,
  POD_KIND,
  REPLICA_SET_KIND,
  SERVICE_KIND,
} from "@/domain/resource"
import { SERVICE_POD_FIELDS } from "@/domain/row-fields"
import {
  ENDPOINT_SLICE,
  ENDPOINT_SLICE_FIELDS,
  SERVICE_NAME_LABEL,
  serviceEndpoints,
  serviceOf,
} from "@/domain/service-endpoints"
import { selectorQuery } from "@/domain/service-ports"
import {
  podGroupsOf,
  REPLICA_SET_OWNER_FIELDS,
  selectedWorkloads,
} from "@/domain/service-workloads"

// For a Service matched by more Pods than this, the read interval is extended. A list takes one
// request per 500 items, so reading the limit of 5,000 items every 10 seconds would exceed the
// detail pane's limit (40 requests per minute).
const MANY_PODS = 1000

// A Service's endpoints and selected workloads. null for kinds other than Service and until the
// object is loaded. Reads EndpointSlices and Pods every 10 seconds (every 30 seconds if there are
// many Pods). If one cannot be read, keeps reading the other. When a re-read fails, and while the
// sections are closed and not being read, previous values are not shown (so that old endpoints do
// not look like the current state). Only when there are Pods owned by a ReplicaSet, reads
// ReplicaSets every 60 seconds to go up to the Deployment.
export function useServiceEndpoints({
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
}: DetailContext) {
  const uid = uidOf(object)
  const service = useMemo(
    () =>
      isSameKind(target.kind, SERVICE_KIND) && uid ? serviceOf(object) : null,
    [target.kind, uid, object],
  )
  const external = service?.externalName ?? null
  const query =
    service && external === null ? selectorQuery(service.selector) : ""
  const open = isOpen("endpoints", true)
  const workloadsOpen = isOpen("workloads", true)
  const send = heldRefusals(refusals, reconnects)
  // Whether many Pods match. Decided by the previously read list.
  const [many, setMany] = useState(false)
  const every = many ? "30s" : "10s"

  const slice = listedKind(kinds, kindList, ENDPOINT_SLICE)
  const wantsSlices = service !== null && external === null && open
  const sliceKind = slice.kind
  const sliceRead = useRead(
    wantsSlices && sliceKind
      ? () =>
          send(listOf(sliceKind, service.namespace), () =>
            api.readObjects(connectionId, sliceKind, {
              namespace: service.namespace,
              labelSelector: `${SERVICE_NAME_LABEL}=${service.name}`,
              fields: ENDPOINT_SLICE_FIELDS,
            }),
          )
      : null,
    {
      key: `${connectionId}/${uid}`,
      every,
      active: live,
      reloads: reconnects,
    },
  )
  const wantsPods = service !== null && query !== "" && (open || workloadsOpen)
  const podRead = useRead(
    wantsPods
      ? () =>
          send(listOf(POD_KIND, service.namespace), () =>
            api.readObjects(connectionId, POD_KIND, {
              namespace: service.namespace,
              labelSelector: query,
              fields: SERVICE_POD_FIELDS,
            }),
          )
      : null,
    {
      // When the selector changes, previous Pods are not mixed in.
      key: `${connectionId}/${uid}/${query}`,
      every,
      active: live,
      reloads: reconnects,
    },
  )
  const isMany = (podRead.value?.table.rows.length ?? 0) > MANY_PODS
  if (many !== isMany) setMany(isMany)
  const sliceTable =
    wantsSlices && !sliceRead.error ? (sliceRead.value?.table ?? null) : null
  const pods =
    wantsPods && !podRead.error ? (podRead.value?.table ?? null) : null

  const direct = useMemo(() => pods && podGroupsOf(pods, null), [pods])
  const ownerRead = useRead(
    service && workloadsOpen && direct?.replicaSetPods
      ? () =>
          send(listOf(REPLICA_SET_KIND, service.namespace), () =>
            api.readObjects(connectionId, REPLICA_SET_KIND, {
              namespace: service.namespace,
              // A Deployment also puts the template's labels on the ReplicaSet.
              labelSelector: query,
              fields: REPLICA_SET_OWNER_FIELDS,
            }),
          )
      : null,
    {
      key: `${connectionId}/${uid}/${query}`,
      every: "60s",
      active: live,
      reloads: reconnects,
    },
  )
  const owners = ownerRead.value?.table ?? null
  const grouped = useMemo(
    () => pods && podGroupsOf(pods, owners),
    [pods, owners],
  )
  // When a Pod of an unknown ReplicaSet appears (a rollout), re-reads without waiting for the
  // interval. Only once for the same set of members.
  const asked = useRef("")
  const strangers = grouped?.unresolved.join() ?? ""
  const settled =
    live && owners !== null && !ownerRead.loading && !ownerRead.stopped
  const refreshOwners = ownerRead.refresh
  useEffect(() => {
    if (!settled || strangers === asked.current) return
    asked.current = strangers
    if (strangers !== "") refreshOwners()
  }, [settled, strangers, refreshOwners])

  const endpoints = useMemo(
    () =>
      service &&
      serviceEndpoints(
        service,
        sliceTable && {
          items: sliceTable.rows.map((row) => row.object),
          truncated: sliceTable.truncated,
        },
        pods,
      ),
    [service, sliceTable, pods],
  )
  const workloads = useMemo(
    () =>
      service && grouped
        ? selectedWorkloads(service.ports, grouped.groups)
        : { rows: [], cautions: [] },
    [service, grouped],
  )
  // While not becoming fresh automatically, adds when the values are from.
  const paused = useRefreshMode() === "paused"

  if (!service || !endpoints) return null
  const asOf = (...times: (number | null)[]) => {
    const known = times.filter((time) => time !== null)
    return paused && known.length > 0 ? Math.min(...known) : null
  }
  const sliceError =
    external === null ? brief(sliceRead.error || slice.error) : ""
  const podsError = brief(podRead.error)
  // If there is a ReplicaSet not traced up to its owner, old and new revisions of one Deployment
  // look like separate workloads.
  const unowned = strangers !== ""
  return {
    endpoints: {
      ...endpoints,
      external,
      query,
      sliceError,
      podsError,
      loading:
        wantsSlices &&
        ((!sliceTable && !sliceError) ||
          (query !== "" && !pods && !podRead.error)),
      readAt: asOf(sliceRead.readAt, podRead.readAt),
    },
    // Does not show the section only when it is known that no Pods match. The absence appears in
    // Endpoints.
    workloads:
      query === "" || (pods && workloads.rows.length === 0)
        ? null
        : {
            rows: workloads.rows,
            cautions: unowned ? [] : workloads.cautions,
            summary:
              pods && !unowned ? String(workloads.rows.length) : undefined,
            podsError,
            // The Deployment name cannot be shown until ReplicaSets are read.
            loading: pods
              ? grouped?.replicaSetPods === true && !owners && !ownerRead.error
              : !podsError,
            ownersError: owners ? "" : brief(ownerRead.error),
            truncated: pods?.truncated ?? false,
            readAt: asOf(podRead.readAt),
          },
    refresh: () => {
      refusals.clear()
      sliceRead.refresh()
      podRead.refresh()
      ownerRead.refresh()
    },
  }
}

export type ServiceSections = NonNullable<
  ReturnType<typeof useServiceEndpoints>
>
