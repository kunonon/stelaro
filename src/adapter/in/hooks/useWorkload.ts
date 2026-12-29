import { useEffect, useMemo, useRef, useState } from "react"
import { POD_METRICS_KIND, readMetrics } from "@/adapter/in/hooks/metrics-api"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { batchKindOf } from "@/domain/batch-kinds"
import { podQueryOf, uidOf } from "@/domain/overview"
import {
  CONTROLLER_REVISION_KIND,
  EVENT_KIND,
  REPLICA_SET_KIND,
} from "@/domain/resource"
import {
  CONTROLLER_REVISION_FIELDS,
  isObserved,
  REPLICA_SET_FIELDS,
  revisionStamp,
  revisionsOf,
  rolloutKindOf,
  rolloutStatus,
} from "@/domain/rollout"
import { fieldSelector } from "@/domain/search-query"
import {
  hasOldPods,
  imageIdNotes,
  ownsPods,
  podUsageOf,
  readyUpdated,
  revisionRows,
  sharedByFailing,
  workloadPods,
} from "@/domain/workload-pods"
import {
  CREATE_EVENT_FIELDS,
  latestCreateEvent,
  readsCreateEvents,
  shortageOf,
  workloadTrouble,
} from "@/domain/workload-trouble"

// If the replica shortage lasts this long (milliseconds), report it even if the reason is unknown.
// Not reported for a momentary shortage during an update or startup.
const SHORTAGE_MS = 20_000

const NOT_OBSERVED =
  "The controller has not processed the latest change yet, so the current revision can't be determined."

// For a workload that has Pods under it: the reason it is not progressing, the progress per
// revision, and the Pods under it. null for kinds without Pods and until loaded.
// The body and the Pods under it use what the detail pane read (every 10 seconds). The following
// three are read here.
// - Revision list (ReplicaSet or ControllerRevision): when opened (also when Run command is
//   opened), when the body's revision or progress changes, and when a Pod of an unknown revision
//   appears.
//   Every 10 seconds only during an update (not on an interval in the Revisions tab).
//   A short update finishes with no in-between state seen, so progress alone does not decide it.
// - Usage: every 15 seconds while the Pods section is open
// - Events of rejected creation: every 30 seconds while replicas are short, for kinds whose
//   Conditions carry no reason. Not used in Logs, so not read there.
export function useWorkload({
  api,
  connectionId,
  target: { kind: targetKind },
  object,
  podTable,
  live,
  lost,
  watching = false,
  tab,
  visible,
  active,
  open,
  reconnects,
  isOpen,
  brief,
}: DetailContext) {
  // Logs also uses the revision list to tell apart Pods of the new revision.
  const inLogs = tab === "logs" && visible && !lost
  // Revisions reads only on open, on Refresh and after a change, and does not re-read on an
  // interval (showTab requests it).
  const inRevisions = tab === "revisions" && visible && !lost
  // Run command reads once when opened, to confirm the owner of the Pod to run in.
  const inRun = open === "run" && active && !lost
  // Whether to continue the reads that determine why it is not progressing. Usage is read only
  // while the overview is shown.
  const explaining = live || watching
  const reading = explaining || inLogs || inRevisions || inRun
  const query = useMemo(() => podQueryOf(object), [object])
  const labels = query?.basis === "selector" ? query.labels : undefined
  const namespace = query?.namespace
  const kind = rolloutKindOf(object)
  const uid = uidOf(object)
  const slot = `${connectionId}/${uid}`

  const stamp = revisionStamp(object)
  const phase = rolloutStatus(object)?.phase
  const moving =
    phase === "unobserved" || phase === "updating" || phase === "waiting"
  // Whether the list is older than the current body. Also held so that a failed re-read is retried
  // every 10 seconds until it can be read.
  const [stale, setStale] = useState(true)
  // In Logs, read even with the section closed.
  const revisionRead = useRead(
    kind &&
      labels &&
      (inLogs ||
        inRevisions ||
        inRun ||
        // Details uses it for the reason of the newest Pod.
        ["why", "rollout", "pods", "details"].some((id) => isOpen(id, true)) ||
        // Reports also examines up to the reports of the current ReplicaSet.
        isOpen("reports"))
      ? async () => {
          const read = await api.readObjects(
            connectionId,
            kind === "Deployment" ? REPLICA_SET_KIND : CONTROLLER_REVISION_KIND,
            {
              namespace,
              labelSelector: labels,
              fields:
                kind === "Deployment"
                  ? REPLICA_SET_FIELDS
                  : CONTROLLER_REVISION_FIELDS,
            },
          )
          // Stamp with the body mark at the time of the request. If the body advances later, this
          // list is stale.
          return read.kind === "read" ? { ...read, stamp } : read
        }
      : null,
    {
      key: slot,
      every: (moving || stale) && !inRevisions && !inRun ? "10s" : "open",
      active: reading,
      reloads: reconnects,
    },
  )
  const revisionTable = revisionRead.value?.table ?? null
  const fresh = revisionRead.value?.stamp === stamp
  if (stale === fresh) setStale(!fresh)

  const revisions = useMemo(
    () => revisionsOf(object, revisionTable, fresh),
    [object, revisionTable, fresh],
  )
  const pods = useMemo(
    () =>
      labels && podTable
        ? workloadPods(
            object,
            podTable,
            kind === "Deployment" ? revisionTable : null,
            revisions,
          )
        : null,
    [labels, podTable, object, kind, revisionTable, revisions],
  )

  // When the list becomes stale, re-read without waiting for the interval. Only once while the same
  // reason lasts, and not while stopped after a rejection (because for a user who cannot read
  // ReplicaSets, the revision of every Pod stays unknown).
  const asked = useRef(new Set<string>())
  const known = new Set(revisions.owned.map(({ key }) => key))
  const strangers = kind
    ? (pods?.pods ?? []).flatMap(({ revision, owned }) =>
        // Ones found to be ReplicaSets of another Deployment do not remain in pods.
        revision && !known.has(revision) && (owned || kind === "Deployment")
          ? [revision]
          : [],
      )
    : []
  const wanted = [
    ...(fresh ? [] : [`stamp ${stamp}`]),
    ...new Set(strangers.map((key) => `revision ${key}`)),
  ]
    .map((reason) => `${slot} ${reason}`)
    .join("\n")
  const settled =
    reading &&
    revisionRead.value !== null &&
    !revisionRead.loading &&
    !revisionRead.stopped
  const refreshRevisions = revisionRead.refresh
  useEffect(() => {
    if (!settled) return
    const reasons = wanted === "" ? [] : wanted.split("\n")
    const isNew = reasons.some((reason) => !asked.current.has(reason))
    // Forget the reasons that disappeared, so that it is requested again when the body returns to
    // the same mark as before.
    asked.current = new Set(reasons)
    if (isNew) refreshRevisions()
  }, [settled, wanted, refreshRevisions])

  const usage = useRead(
    // Jobs and the like do not show the Pod table (they show Attempts), so usage is not read.
    labels && !batchKindOf(object) && isOpen("pods", true)
      ? () =>
          readMetrics(api, connectionId, () =>
            api.readObjects(connectionId, POD_METRICS_KIND, {
              namespace,
              labelSelector: labels,
              fields: ["containers"],
            }),
          )
      : null,
    { key: slot, every: "15s", active: live, reloads: reconnects },
  )
  // When it can no longer be read, do not keep showing old usage (same as the Resources section).
  const usageTable = usage.error ? null : (usage.value?.table ?? null)
  const usages = useMemo(() => {
    if (!usageTable) return null
    const metrics = new Map(
      usageTable.rows.map(({ name, object }) => [name, object]),
    )
    return new Map(
      (pods?.pods ?? []).map(({ row }) => [
        row.key,
        podUsageOf(row.object, metrics.get(row.name)),
      ]),
    )
  }, [usageTable, pods])

  const readsEvents = readsCreateEvents(object)
  // This event also determines whether to show the reason section and its summary while closed. It
  // is read even with the section closed.
  const eventRead = useRead(
    readsEvents
      ? () =>
          api.readObjects(connectionId, EVENT_KIND, {
            namespace,
            fieldSelector: `${fieldSelector("involvedObject.uid", uid)},reason=FailedCreate`,
            fields: CREATE_EVENT_FIELDS,
          })
      : null,
    { key: slot, every: "30s", active: explaining, reloads: reconnects },
  )
  const eventTable = eventRead.value?.table ?? null

  const short = shortageOf(object) !== null
  const [lasting, setLasting] = useState(false)
  useEffect(() => {
    if (!short || !uid) return
    const timer = setTimeout(() => setLasting(true), SHORTAGE_MS)
    return () => {
      clearTimeout(timer)
      setLasting(false)
    }
  }, [short, uid])

  const trouble = useMemo(
    () =>
      workloadTrouble(
        object,
        pods,
        revisions,
        {
          read: eventTable !== null,
          error: eventRead.error,
          latest: eventTable && latestCreateEvent(eventTable),
        },
        { now: Date.now(), lasting },
      ),
    [object, pods, revisions, eventTable, eventRead.error, lasting],
  )

  if (!labels) return null
  const newRevision = revisions.owned.find(
    ({ key }) => key === revisions.newest,
  )
  const updatedReady =
    kind === "Deployment"
      ? revisionRead.error
        ? null
        : (newRevision?.available ?? null)
      : // Derived from the number of Pods, so only when all Pods have been read.
        pods && !pods.truncated && revisions.newest !== null
        ? readyUpdated(pods)
        : null
  const status = rolloutStatus(object, updatedReady)
  const revisionError = brief(revisionRead.error)
  const currentRow = revisionTable?.rows.find(
    ({ object }) => uidOf(object) === revisions.newest,
  )
  // Whether the Pods under it could be selected by the owner's uid. If not, the heading says they
  // were selected by label only.
  const byOwner =
    ownsPods(object) && (kind !== "Deployment" || revisionTable !== null)
  // The number of Pods whose owner cannot be confirmed. 0 while still confirming.
  const unresolved =
    byOwner && (kind !== "Deployment" || settled) ? (pods?.unknown ?? 0) : 0
  return {
    // The key of the new revision. null if unknown.
    newest: revisions.newest,
    // The ReplicaSet of the Deployment's current revision. currentPending means the revision list
    // is being read and it is not decided yet.
    current:
      kind === "Deployment" && currentRow
        ? { name: currentRow.name, uid: revisions.newest ?? "" }
        : null,
    currentPending:
      kind === "Deployment" && revisions.pending && !revisionError,
    // For an object that is gone or recreated, do not make a verdict from stopped reads.
    trouble:
      lost || !trouble
        ? null
        : {
            trouble,
            eventsLoading:
              readsEvents && eventRead.loading && eventTable === null,
            eventsError: readsEvents ? brief(eventRead.error) : "",
          },
    rollout:
      lost || !status
        ? null
        : {
            status,
            rows: pods && revisionRows(revisions, pods),
            note: revisions.note,
            // The revision list is being read and the newer side is not yet known.
            pending: revisions.pending && !revisionError,
            // StatefulSet can be split using Pod labels and the body's status even without the
            // list.
            grouped: kind === "StatefulSet" || revisionTable !== null,
            error: revisionError,
            unresolved,
            truncated: pods?.truncated ?? false,
          },
    // The whole set of revisions, used by the Revisions tab and for the reason of the newest Pod.
    history: kind && {
      ...revisions,
      // The reason the current revision cannot be determined.
      note:
        revisions.newest === null && !isObserved(object) && !revisions.pending
          ? NOT_OBSERVED
          : revisions.note,
      read: revisionTable !== null,
      truncated: revisionTable?.truncated ?? false,
      error: revisionError,
      members: pods,
      // The number of Pods per revision. null unless all could be read (not written as 0).
      counts:
        pods && !pods.truncated && pods.unknown === 0
          ? new Map(
              revisionRows(revisions, pods).map(({ key, pods }) => [key, pods]),
            )
          : null,
    },
    // The Pods under it, and the number excluded. null if not read yet.
    members: pods,
    refreshRevisions,
    podsTitle: byOwner
      ? `Pods of this ${targetKind.kind}`
      : "Pods matching the selector",
    pods: pods && {
      pods: pods.pods,
      others: pods.others,
      // Whether the revision list that determines owners is still being read. Once it is read, Pods
      // that are undetermined stay undetermined.
      checking:
        kind === "Deployment" &&
        reading &&
        pods.unknown > 0 &&
        (revisionRead.loading ||
          (revisionTable === null && revisionRead.error === "")),
      unresolved,
      marked: hasOldPods(pods),
      notes: [
        lost
          ? "No longer updated. These pods may have changed or been deleted since they were read."
          : null,
        sharedByFailing(pods, revisions),
        ...imageIdNotes(pods),
      ].filter((note) => note !== null),
      usages,
      usageError: brief(usage.error),
    },
    refresh: () => {
      revisionRead.refresh()
      usage.refresh()
      eventRead.refresh()
    },
  }
}

export type WorkloadSections = NonNullable<ReturnType<typeof useWorkload>>
