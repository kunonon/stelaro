import { objectReader, readListed } from "@/adapter/in/hooks/object-reader"
import { offeredKinds } from "@/adapter/in/hooks/offered-kinds"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  BACKUP_FIELDS,
  SCHEDULE_FIELDS,
  scheduleLines,
  VELERO_GROUP,
} from "@/domain/backups"
import { SNAPSHOT_GROUP } from "@/domain/claim-snapshots"
import { listedNote } from "@/domain/read-note"
import {
  isSameKind,
  NAMESPACE_KIND,
  PERSISTENT_VOLUME_CLAIM_KIND,
} from "@/domain/resource"

const WANTED = ["Schedule", "Backup"].map((kind) => ({
  group: VELERO_GROUP,
  kind,
}))

// The Backups section of PersistentVolumeClaims and Namespaces. null on clusters without Velero and
// for other kinds.
// Read once when the section is opened. Snapshots appear in the Storage section, so they are not
// repeated here.
export function useBackups(context: DetailContext) {
  const { target, live, reconnects, refusals, isOpen, brief } = context
  const isClaim = isSameKind(target.kind, PERSISTENT_VOLUME_CLAIM_KIND)
  const namespace = isSameKind(target.kind, NAMESPACE_KIND)
    ? target.name
    : isClaim
      ? (target.namespace ?? "")
      : ""
  const shown = namespace !== "" && offeredKinds(context, WANTED) !== null
  const backups = useRead(
    shown && isOpen("backups")
      ? async () => {
          const reader = objectReader(context)
          const [schedules, made] = await Promise.all(
            [SCHEDULE_FIELDS, BACKUP_FIELDS].map((fields, index) =>
              readListed(context, reader, WANTED[index], { fields }),
            ),
          )
          return {
            kind: "read" as const,
            readAt: Date.now(),
            schedules,
            backups: made,
          }
        }
      : null,
    {
      key: JSON.stringify([context.connectionId, namespace]),
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  if (!shown) return null
  const { value } = backups
  const lines =
    value && scheduleLines(namespace, value.schedules, value.backups)
  const notes = value
    ? [
        listedNote("Velero Schedules", {
          ...value.schedules,
          error: brief(value.schedules.error),
        }),
        listedNote("Velero Backups", {
          ...value.backups,
          error: brief(value.backups.error),
        }),
      ].filter(Boolean)
    : []
  return {
    lines,
    // Write that there is none only when the lists were all read
    empty:
      value?.schedules.items &&
      !value.schedules.truncated &&
      lines?.length === 0
        ? `No Velero Schedule that includes namespace ${namespace} was found.`
        : "",
    notes,
    snapshotsInStorage:
      isClaim &&
      offeredKinds(context, [
        { group: SNAPSHOT_GROUP, kind: "VolumeSnapshot" },
      ]) !== null,
    loading: backups.loading,
    readAt: backups.readAt,
    error: brief(backups.error),
    refresh: () => {
      refusals.clear()
      backups.refresh()
    },
  }
}

export type BackupsValue = NonNullable<ReturnType<typeof useBackups>>
