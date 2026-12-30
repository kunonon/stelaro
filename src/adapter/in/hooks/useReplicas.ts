import { useMemo } from "react"
import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import { brokenUpdateNote } from "@/domain/ordinal-updates"
import { replicaTable } from "@/domain/ordinals"
import { uidOf } from "@/domain/overview"
import { claimTemplatesOf } from "@/domain/references"
import { PERSISTENT_VOLUME_CLAIM_KIND } from "@/domain/resource"
import { CLAIM_FIELDS } from "@/domain/storage"

// Table per ordinal of a StatefulSet. null for other kinds. Pods are those the detail pane read
// (every 10 seconds). Only the PersistentVolumeClaim list is read here, when there is a template,
// at the same interval as Pods while the Pods section is open.
export function useReplicas(
  {
    api,
    connectionId,
    target,
    object,
    live,
    reconnects,
    refusals,
    isOpen,
    brief,
  }: DetailContext,
  workload: WorkloadSections | null,
) {
  const namespace = target.namespace ?? ""
  const claims = useRead(
    claimTemplatesOf(object).length > 0 && isOpen("pods", true)
      ? () =>
          heldRefusals(refusals, reconnects)(
            listOf(PERSISTENT_VOLUME_CLAIM_KIND, namespace),
            () =>
              api.readObjects(connectionId, PERSISTENT_VOLUME_CLAIM_KIND, {
                namespace,
                fields: CLAIM_FIELDS,
              }),
          )
      : null,
    {
      key: `${connectionId}/${uidOf(object)}`,
      every: "10s",
      active: live,
      reloads: reconnects,
    },
  )
  const read = claims.value?.table ?? null
  const members = workload?.members ?? null
  const table = useMemo(
    () =>
      replicaTable(object, members, {
        items: read?.rows.map(({ object }) => object) ?? null,
        error: "",
        truncated: read?.truncated ?? false,
      }),
    [object, members, read],
  )
  if (!table || !workload) return null
  const broken = brokenUpdateNote(object, members)
  return {
    ...table,
    namespace,
    // The same names as the revision table of the Rollout section. Unknown revisions are not
    // included.
    revisions: new Map(
      (workload.history?.owned ?? []).map(({ key, label }) => [key, label]),
    ),
    notes: broken ? [broken] : [],
    claimsRead: read !== null,
    claimsTruncated: read?.truncated ?? false,
    claimsError: brief(claims.error),
    refresh: () => {
      refusals.clear()
      claims.refresh()
    },
  }
}

export type ReplicasValue = NonNullable<ReturnType<typeof useReplicas>>
