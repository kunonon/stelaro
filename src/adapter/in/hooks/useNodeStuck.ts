import { useMemo } from "react"
import { objectReader } from "@/adapter/in/hooks/object-reader"
import { readAttachments, readVolumes } from "@/adapter/in/hooks/storage-reads"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { isDeleting } from "@/domain/eviction"
import { isOutOfService } from "@/domain/node-change"
import { NODE_POD_FIELDS, onNode } from "@/domain/node-pods"
import { stuckLines } from "@/domain/node-stuck"
import { uidOf } from "@/domain/overview"
import { cappedNote, unreadNote } from "@/domain/read-note"
import { isSameKind, NODE_KIND, POD_KIND } from "@/domain/resource"
import { nodePlaceOf } from "@/domain/storage"

// Pods that do not finish deleting and VolumeAttachments left on a Node that is not Ready. null for
// a Node that is Ready and has no out-of-service taint. Read when the section is opened and when
// the set of Pods being deleted changes.
export function useNodeStuck(context: DetailContext) {
  const {
    connectionId,
    target,
    object,
    podTable,
    live,
    reconnects,
    refusals,
    isOpen,
    brief,
  } = context
  const uid = uidOf(object)
  const { ready } = nodePlaceOf(object)
  const marked = isOutOfService(object)
  const shown =
    isSameKind(target.kind, NODE_KIND) &&
    uid !== "" &&
    (ready !== "Ready" || marked)
  const deleting = useMemo(
    () =>
      (podTable?.rows ?? [])
        .filter((row) => isDeleting(row.object))
        .map(({ key }) => key)
        .sort(),
    [podTable],
  )
  const reader = objectReader(context)
  const read = useRead(
    shown && isOpen("stuck", true)
      ? async () => {
          const [pods, volumes, attachments] = await Promise.all([
            reader.many(POD_KIND, {
              fieldSelector: onNode(target.name),
              fields: NODE_POD_FIELDS,
            }),
            readVolumes(reader),
            readAttachments(reader),
          ])
          return {
            kind: "read" as const,
            readAt: Date.now(),
            pods,
            volumes,
            attachments,
          }
        }
      : null,
    {
      key: JSON.stringify([connectionId, uid, deleting]),
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  if (!shown) return null
  const { value } = read
  const note = (
    what: string,
    { error, truncated }: { error: string; truncated: boolean },
  ) =>
    error
      ? [unreadNote(what, brief(error))]
      : truncated
        ? [cappedNote(what)]
        : []
  return {
    ready,
    marked,
    // null if Pods cannot be read. Does not write that none remain.
    lines:
      value?.pods.items &&
      stuckLines(
        target.name,
        {
          pods: value.pods,
          volumes: value.volumes,
          attachments: value.attachments.items,
        },
        value.readAt,
        ready === "Ready",
      ),
    // Whether only some of the Pods could be read. Writes neither that none remain nor the other
    // counts.
    partial: value?.pods.truncated ?? false,
    // Number of this Node's Pods whose deletion has not started.
    others: value?.pods.truncated
      ? 0
      : (value?.pods.items?.filter((pod) => !isDeleting(pod)).length ?? 0),
    loading: read.loading,
    notes: value
      ? [
          ...note("pods", value.pods),
          ...note("PersistentVolumes", value.volumes),
          ...note("VolumeAttachments", value.attachments),
        ]
      : [],
    readAt: read.readAt,
    refresh: () => {
      refusals.clear()
      read.refresh()
    },
  }
}

export type NodeStuck = NonNullable<ReturnType<typeof useNodeStuck>>
