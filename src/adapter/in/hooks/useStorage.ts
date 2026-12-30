import { useMemo, useState } from "react"
import { objectReader, shownCheck } from "@/adapter/in/hooks/object-reader"
import { offeredKinds } from "@/adapter/in/hooks/offered-kinds"
import {
  readClaims,
  readStorageClass,
  readVolume,
} from "@/adapter/in/hooks/storage-reads"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { PROGRESS_LIMIT_MS } from "@/adapter/in/hooks/useProgress"
import { type ReadEvery, useRead } from "@/adapter/in/hooks/useRead"
import type { UsedBySection } from "@/adapter/in/hooks/useUsedBy"
import { expandBlocker, expansionOf } from "@/domain/claim-expansion"
import {
  driverOf,
  readAgain,
  SNAPSHOT_FIELDS,
  SNAPSHOT_GROUP,
  type SnapshotLine,
  snapshotBlocker,
  snapshotLines,
  startRestore,
} from "@/domain/claim-snapshots"
import { type PodWarning, warningsOf } from "@/domain/pod-trouble"
import { cappedNote, unreadNote } from "@/domain/read-note"
import {
  isSameKind,
  PERSISTENT_VOLUME_CLAIM_KIND,
  type RelatedRef,
} from "@/domain/resource"
import {
  claimOf,
  claimReasons,
  claimsOfTemplate,
  podsUsing,
  templateOf,
  volumeOf,
} from "@/domain/storage"

const read = <T extends object>(value: T) => ({
  kind: "read" as const,
  readAt: Date.now(),
  ...value,
})

// Storage, expansion and snapshots of a PersistentVolumeClaim. null for other kinds. Receives the
// using Pods and StatefulSet templates as read by Used by, and does not read them here.
export function useStorage(
  context: DetailContext,
  usedBy: UsedBySection | null,
) {
  const { target, object, events, live, reconnects, refusals, isOpen, brief } =
    context
  const isClaim = isSameKind(target.kind, PERSISTENT_VOLUME_CLAIM_KIND)
  const claim = useMemo(
    () => (isClaim && object !== null ? claimOf(object) : null),
    [isClaim, object],
  )
  const namespace = target.namespace ?? ""
  const reader = objectReader(context)
  const open = claim !== null && isOpen("storage", true)
  // Holds one-time reads per target. Does not read if name is empty.
  const slot = (name: string) => ({
    key: JSON.stringify([context.connectionId, claim?.uid, name]),
    active: live,
    reloads: reconnects,
  })

  const volumeName = claim?.volume ?? ""
  const volumeRead = useRead(
    open && volumeName
      ? async () => read({ check: await readVolume(reader, volumeName) })
      : null,
    { ...slot(volumeName), every: "60s" },
  )
  const className = claim?.storageClass ?? ""
  const classRead = useRead(
    open && className
      ? async () => read({ check: await readStorageClass(reader, className) })
      : null,
    { ...slot(className), every: "open" },
  )
  const volume = shownCheck(volumeRead.value?.check, volumeRead.loading, brief)
  const storageClass = shownCheck(
    classRead.value?.check,
    classRead.loading,
    brief,
  )

  const workloads = usedBy?.workloads ?? null
  const template = useMemo(
    () => (claim && workloads ? templateOf(claim.name, workloads) : null),
    [claim, workloads],
  )
  const siblingsRead = useRead(
    open && template
      ? async () => read(await readClaims(reader, namespace))
      : null,
    { ...slot(template?.template ?? ""), every: "open" },
  )

  const offered = isClaim
    ? offeredKinds(context, [{ group: SNAPSHOT_GROUP, kind: "VolumeSnapshot" }])
    : null
  const snapshotKind = offered?.kinds[0] ?? null
  // When the created count advances, re-reads the list.
  const created = context.created
  const listing = {
    ...slot("snapshots"),
    reloads: reconnects + created.length,
  }
  // Keeps reading only while something is not yet usable.
  const [every, setEvery] = useState<ReadEvery>("open")
  const snapshotsRead = useRead(
    open && snapshotKind
      ? async () =>
          read(
            await reader.many(snapshotKind, {
              namespace,
              fields: SNAPSHOT_FIELDS,
            }),
          )
      : null,
    { ...listing, every },
  )
  const items = snapshotsRead.value?.items ?? null
  const lines = useMemo(
    () => (claim && items ? snapshotLines(claim, items) : null),
    [claim, items],
  )
  // Time the last change was seen (local clock). Not compared with times stamped by the cluster's
  // clock.
  const [seen, setSeen] = useState({ lines: "", at: 0 })
  const readAt = snapshotsRead.readAt ?? 0
  const shown = JSON.stringify(lines)
  const changed = lines !== null && shown !== seen.lines
  if (changed) setSeen({ lines: shown, at: readAt })
  const still = !changed && readAt - seen.at >= PROGRESS_LIMIT_MS
  const next = (lines && readAgain(lines, still)) ?? "open"
  if (next !== every) setEvery(next)

  const pods = useMemo(
    () => (claim && usedBy?.pods ? podsUsing(claim.name, usedBy.pods) : null),
    [claim, usedBy?.pods],
  )
  if (!claim) return null

  const expansion = expansionOf(object)
  const reasons = claimReasons(claim, {
    volume,
    storageClass,
    pods,
    podsNote: usedBy?.podsNote ?? "",
  })
  // Reasons not evident from the read facts alone are written by drivers and controllers in Warning
  // events.
  const warning: PodWarning | null =
    events &&
    !claim.deleting &&
    (claim.phase === "Pending" || expansion.stage === "failed")
      ? (warningsOf(object, events)[0] ?? null)
      : null
  const details = volume.state === "found" ? volumeOf(volume.object) : null
  const siblings = siblingsRead.value
  const snapshotNames = new Set(lines?.map(({ name }) => name))

  return {
    claim,
    namespace,
    expansion,
    reasons,
    warning,
    volume,
    details,
    storageClass,
    pods,
    podsNote: usedBy?.podsNote ?? "",
    podsReadAt: usedBy?.readAt ?? null,
    template,
    // Sentence saying StatefulSets could not be read, or only partly. Cannot say whether it was
    // created from a template.
    templateGap: template ? "" : (usedBy?.statefulSetsNote ?? ""),
    siblings: template && {
      // The row of the opened object follows the object re-read every 10 seconds.
      claims: siblings?.items
        ? claimsOfTemplate(template, siblings.items).map((entry) =>
            entry.uid === claim.uid ? claim : entry,
          )
        : null,
      note: siblings?.error
        ? unreadNote("PersistentVolumeClaims", brief(siblings.error))
        : siblings?.truncated
          ? cappedNote("PersistentVolumeClaims")
          : "",
    },
    expandBlocker: expandBlocker(claim, storageClass),
    snapshots: offered && {
      kind: snapshotKind,
      lines,
      readAt: snapshotsRead.readAt,
      note: !snapshotKind
        ? unreadNote("the VolumeSnapshot API", brief(offered.error))
        : snapshotsRead.value?.error
          ? unreadNote("VolumeSnapshots", brief(snapshotsRead.value.error))
          : snapshotsRead.value?.truncated
            ? cappedNote("VolumeSnapshots")
            : "",
      driver: driverOf(volume, storageClass),
      blocker: snapshotBlocker(claim, details),
      // What was created in this tab from snapshots of this PersistentVolumeClaim.
      restored: created.flatMap(({ target, snapshot }): RelatedRef[] =>
        target && target.namespace === namespace && snapshotNames.has(snapshot)
          ? [
              {
                group: "",
                kind: target.kind.kind,
                namespace: target.namespace,
                name: target.name,
              },
            ]
          : [],
      ),
      restore: (line: SnapshotLine) =>
        context.openTool({
          kind: "create",
          resource: PERSISTENT_VOLUME_CLAIM_KIND,
          start: startRestore(object, line, { namespace, storageClass }),
        }),
    },
    readOnly: context.readOnly,
    refresh: () => {
      refusals.clear()
      // Waits once more for snapshots it gave up waiting for.
      setSeen((now) => ({ ...now, at: Date.now() }))
      for (const one of [volumeRead, classRead, siblingsRead, snapshotsRead])
        one.refresh()
    },
  }
}

export type StorageValue = NonNullable<ReturnType<typeof useStorage>>
