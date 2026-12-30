import { useMemo } from "react"
import {
  type ListRead,
  objectReader,
  shownCheck,
} from "@/adapter/in/hooks/object-reader"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import {
  readAttachments,
  readClaim,
  readVolume,
} from "@/adapter/in/hooks/storage-reads"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { record } from "@/domain/json"
import { uidOf } from "@/domain/overview"
import {
  attachedElsewhere,
  type ClaimRead,
  distinctClaims,
  isAttachable,
  isUnassigned,
  type Listed,
  nodeNameOf,
  placedClaims,
  podClaimsOf,
  volumeLine,
  volumeNodes,
  volumeTrouble,
} from "@/domain/pod-volumes"
import { cappedNote, unreadNote } from "@/domain/read-note"
import {
  type Check,
  isFinished,
  POD_REFERENCE_FIELDS,
} from "@/domain/references"
import { isSameKind, NODE_KIND, POD_KIND } from "@/domain/resource"
import {
  type Attachment,
  claimOf,
  NODE_PLACE_FIELDS,
  nodePlaceOf,
} from "@/domain/storage"

// Reads one per name. Failures are inside the read values, so the whole does not fail.
async function eachOf<T>(
  names: readonly string[],
  one: (name: string) => Promise<T>,
): Promise<Record<string, T>> {
  const results = await settleLimited(names.map((name) => () => one(name)))
  return Object.fromEntries(
    results.flatMap((result, at) =>
      result.status === "fulfilled" ? [[names[at], result.value]] : [],
    ),
  )
}

const LOADING: Listed<never> = { items: null, error: "", truncated: false }

// Status of the PersistentVolumeClaims a Pod uses, and the Nodes they are attached to. null for
// Pods not using PersistentVolumeClaims and for other kinds. PersistentVolumeClaims and
// PersistentVolumes are read every 60 seconds. There can be many VolumeAttachments and Nodes, so
// they are read every 60 seconds only while waiting for the Pod to start running (it may wait to
// detach from the previous Node); otherwise they are read when opened and when the Pod's Node,
// phase or PersistentVolume changes.
export function usePodVolumes(context: DetailContext) {
  const { target, object, live, reconnects, refusals, isOpen, brief } = context
  const isPod = isSameKind(target.kind, POD_KIND)
  const claims = useMemo(
    () => (isPod ? podClaimsOf(object) : []),
    [isPod, object],
  )
  const names = [...new Set(claims.map(({ claim }) => claim))]
  const namespace = target.namespace ?? ""
  const reader = objectReader(context)
  const open = names.length > 0 && isOpen("volumes", true)
  const uid = uidOf(object)

  const claimsRead = useRead(
    open
      ? async () => ({
          kind: "read" as const,
          reads: await eachOf(names, async (name): Promise<ClaimRead> => {
            const claim = await readClaim(reader, namespace, name)
            const volume =
              claim.state === "found" ? claimOf(claim.object).volume : ""
            return {
              claim,
              volume: volume ? await readVolume(reader, volume) : null,
            }
          }),
          readAt: Date.now(),
        })
      : null,
    {
      key: JSON.stringify([context.connectionId, uid, names]),
      every: "60s",
      active: live,
      reloads: reconnects,
    },
  )
  const reads = claimsRead.value?.reads
  const placed = useMemo(
    () => placedClaims(object, reads ?? {}),
    [object, reads],
  )
  const unscheduled = isUnassigned(object)
  const { phase } = record(record(object).status)
  const finished = isFinished(object)
  const attachable = placed.some(isAttachable)
  // If the Node is not decided, looks for Nodes matching the PersistentVolume conditions.
  const limited = unscheduled && volumeNodes(placed, null) !== null

  const placesRead = useRead(
    open && reads && (attachable || limited)
      ? async () => {
          const attachments = attachable ? await readAttachments(reader) : null
          const wrong = [
            ...new Set(
              placed.flatMap((entry) =>
                attachedElsewhere(object, entry, attachments),
              ),
            ),
          ]
          const [nodes, holders, pods] = await Promise.all([
            limited
              ? reader.many(NODE_KIND, { fields: NODE_PLACE_FIELDS })
              : null,
            eachOf(wrong, (name) =>
              reader.one(
                { kind: NODE_KIND, namespace: null, name },
                NODE_PLACE_FIELDS,
              ),
            ),
            wrong.length > 0
              ? reader.many(POD_KIND, {
                  namespace,
                  fields: [...POD_REFERENCE_FIELDS, "spec/nodeName"],
                })
              : null,
          ])
          return {
            kind: "read" as const,
            readAt: Date.now(),
            attachments,
            nodes,
            holders,
            pods,
          }
        }
      : null,
    {
      key: JSON.stringify([
        context.connectionId,
        uid,
        nodeNameOf(object),
        phase,
        placed.map(({ name }) => name),
        // When PersistentVolumes are read later, the lists to read change.
        attachable,
        limited,
      ]),
      every: phase === "Running" || finished ? "open" : "60s",
      active: live,
      reloads: reconnects,
    },
  )
  if (names.length === 0) return null

  const places = placesRead.value
  const short = <T extends ListRead | Listed<Attachment>>(list: T): T => ({
    ...list,
    error: brief(list.error),
  })
  const attachments: Listed<Attachment> | null = !places
    ? LOADING
    : places.attachments && short(places.attachments)
  const nodes = places?.nodes ? short(places.nodes) : null
  const holders = Object.fromEntries(
    Object.entries(places?.holders ?? {}).map(
      ([name, check]): [string, Check] => [
        name,
        shownCheck(check, false, brief),
      ],
    ),
  )
  const shown = placed.map((entry) => ({
    ...entry,
    read: {
      claim: shownCheck(entry.read.claim, false, brief),
      volume: entry.read.volume && shownCheck(entry.read.volume, false, brief),
    },
  }))
  // Names only what was read, with text giving the read time.
  const placeKinds = [
    ...(places?.attachments?.items ? ["Attachments"] : []),
    ...(places?.nodes?.items ||
    Object.values(holders).some(({ state }) => state !== "unknown")
      ? ["Nodes"]
      : []),
  ]
  return {
    namespace,
    lines: shown.map((entry) => volumeLine(entry, attachments, finished)),
    troubles: distinctClaims(shown).flatMap((entry) => {
      const trouble = volumeTrouble(object, entry, attachments, {
        nodes: holders,
        pods: places?.pods ? short(places.pods) : null,
      })
      return trouble ? [trouble] : []
    }),
    // Only Pods with no Node decided.
    nodes: limited
      ? volumeNodes(shown, nodes?.items?.map(nodePlaceOf) ?? null)
      : null,
    nodesNote: nodes?.error
      ? unreadNote("nodes", nodes.error)
      : nodes?.truncated
        ? cappedNote("nodes")
        : "",
    notes: attachments?.error
      ? [unreadNote("VolumeAttachments", attachments.error)]
      : attachments?.truncated
        ? [cappedNote("VolumeAttachments")]
        : [],
    readAt: claimsRead.readAt,
    // The lists that were read (Attachments, Nodes) and their times. Empty and null if not needed
    // or not yet.
    placeKinds,
    placesReadAt: placesRead.readAt,
    refresh: () => {
      refusals.clear()
      claimsRead.refresh()
      placesRead.refresh()
    },
  }
}

export type VolumesValue = NonNullable<ReturnType<typeof usePodVolumes>>
