import { useMemo } from "react"
import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import { useNamespaceList } from "@/adapter/in/hooks/useAppliedPolicies"
import { isAutoscaler } from "@/adapter/in/hooks/useAutoscaling"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { autoscalerOf } from "@/domain/autoscaler"
import { isRecord, list, record } from "@/domain/json"
import { labelSelectorText } from "@/domain/overview"
import { cappedNote, unreadNote } from "@/domain/read-note"
import { kindKey, POD_KIND } from "@/domain/resource"
import {
  countsClaims,
  RESOURCE_QUOTA_FIELDS,
  RESOURCE_QUOTA_KIND,
} from "@/domain/resource-quota"
import {
  podsToMax,
  type RoomToGrow,
  roomToGrow,
  TARGET_POD_FIELDS,
} from "@/domain/room-to-grow"
import { labelsOf, selectorQuery } from "@/domain/service-ports"

// Some kinds (ReplicationController) write only label pairs.
const selectorText = (selector: unknown) =>
  isRecord(record(selector).matchLabels) ||
  Array.isArray(record(selector).matchExpressions)
    ? labelSelectorText(selector)
    : selectorQuery(labelsOf(selector))

// How many Pods can be created within the remaining ResourceQuota when the HPA scales up to
// maxReplicas. When the section is opened, reads the target's selector, its Pods and ResourceQuotas
// once each.
export function useRoomToGrow(context: DetailContext) {
  const {
    api,
    connectionId,
    target,
    kinds,
    kindList,
    object,
    live,
    reconnects,
    refusals,
    isOpen,
    brief,
  } = context
  const applies = isAutoscaler(target.kind) && object !== null
  const { namespace } = target
  const autoscaler = useMemo(() => autoscalerOf(object), [object])
  const wanted = applies && namespace !== null && isOpen("room", true)
  const { name } = autoscaler.target
  const found = listedKind(kinds, kindList, autoscaler.target)
  const { kind } = found
  const send = heldRefusals(refusals, reconnects)
  const options = { every: "open", active: live, reloads: reconnects } as const
  const scaled = useRead(
    wanted && kind
      ? () =>
          send(`get ${kindKey(kind)} ${namespace} ${name}`, () =>
            api.readObject(connectionId, { kind, namespace, name }, [
              "spec/selector",
              "spec/volumeClaimTemplates/metadata/name",
            ]),
          )
      : null,
    {
      ...options,
      key: `${connectionId}/${namespace}/${kind ? kindKey(kind) : ""}/${name}`,
    },
  )
  const spec = record(record(scaled.value?.object).spec)
  const selector = selectorText(spec.selector)
  const pods = useRead(
    wanted && selector && !scaled.error
      ? () =>
          send(listOf(POD_KIND, namespace), () =>
            api.readObjects(connectionId, POD_KIND, {
              namespace,
              labelSelector: selector,
              fields: TARGET_POD_FIELDS,
            }),
          )
      : null,
    { ...options, key: `${connectionId}/${namespace}/${selector}` },
  )
  const quotas = useNamespaceList(
    context,
    wanted ? RESOURCE_QUOTA_KIND : null,
    "ResourceQuotas",
    RESOURCE_QUOTA_FIELDS,
    { every: "open" },
  )
  const podTable = pods.error ? null : pods.value?.table
  const claims = list(spec.volumeClaimTemplates).length > 0
  const targetError = found.error || scaled.error
  const reason = targetError
    ? unreadNote("the target", brief(targetError))
    : scaled.value && !selector
      ? "The target has no pod selector."
      : pods.error
        ? unreadNote("pods of the target", brief(pods.error))
        : quotas.error
          ? unreadNote("ResourceQuotas", quotas.error)
          : ""
  const room = useMemo((): RoomToGrow | null => {
    // That there is no quota is known even if Pods cannot be read.
    const known = quotas.items?.length === 0 && !quotas.truncated
    if (known) return roomToGrow([], [])
    if (reason)
      return {
        text: `Can't tell how many pods fit the quota. ${reason}`,
        lines: [],
        notes: [],
      }
    if (!podTable || !quotas.items) return null
    const result = roomToGrow(
      podTable.rows.map((row) => row.object),
      quotas.items,
    )
    return {
      ...result,
      notes: [
        ...result.notes,
        ...(podTable.truncated ? [cappedNote("pods")] : []),
        ...(quotas.truncated ? [cappedNote("ResourceQuotas")] : []),
        ...(claims && quotas.items.some(countsClaims)
          ? ["The volume claims of new pods are not included."]
          : []),
      ],
    }
  }, [reason, podTable, quotas.items, quotas.truncated, claims])
  if (!applies) return null
  return {
    needed: podsToMax(autoscaler),
    room,
    readAt: quotas.readAt,
    refresh: () => {
      quotas.refresh()
      scaled.refresh()
      pods.refresh()
    },
  }
}

export type RoomToGrowValue = NonNullable<ReturnType<typeof useRoomToGrow>>
