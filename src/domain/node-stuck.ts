// Ties Pods left behind on an unresponsive Node to their volumes and VolumeAttachments.
import { isDeleting } from "@/domain/eviction"
import { record, text } from "@/domain/json"
import { terminatingFacts } from "@/domain/node-pods"
import { uidOf } from "@/domain/overview"
import { podClaimsOf } from "@/domain/pod-volumes"
import type { Listed } from "@/domain/read-note"
import { type Attachment, volumeOf } from "@/domain/storage"

export interface StuckLine {
  key: string
  // A Pod whose deletion does not finish. Null if only the VolumeAttachment remains.
  pod: { namespace: string; name: string } | null
  // Whether cleanup can be said to remain. Volumes in use and volumes whose use is unknown are not
  // counted.
  left: boolean
  facts: string[]
  volumes: string[]
}

export interface StuckReads {
  pods: Listed
  // If unreadable or cut off, it does not write that no Pod uses it.
  volumes: Listed
  attachments: readonly Attachment[] | null
}

const attachmentText = ({ attached, detachError }: Attachment) =>
  `${attached ? "attached to this node" : "not attached, but its VolumeAttachment is still there"}${detachError ? `. Detach error: ${detachError}` : ""}`

// For a VolumeAttachment whose using Pod is not found, why it cannot be said that no Pod uses it.
// Null if it can.
function unsureText(
  volume: string,
  claimed: boolean,
  { pods, volumes }: StuckReads,
): string | null {
  const unsure = (reason: string) =>
    `Can't tell which pod uses it, because ${reason}`
  if (!claimed) {
    if (volumes.items === null)
      return unsure("PersistentVolumes could not be read")
    const listed = volumes.items.some(
      (object) => text(record(record(object).metadata).name) === volume,
    )
    if (!listed)
      return unsure(
        volumes.truncated
          ? "only some PersistentVolumes were read"
          : "no PersistentVolume with that name was found",
      )
  }
  return pods.items === null || pods.truncated
    ? unsure("not all pods on this node were read")
    : null
}

// ready is whether the Node is Ready. If Ready, volumes in use are normal and are not listed.
export function stuckLines(
  node: string,
  reads: StuckReads,
  now: number,
  ready = false,
): StuckLine[] {
  const pods = reads.pods.items ?? []
  const bound = (reads.volumes.items ?? []).flatMap((object) => {
    const { claim } = volumeOf(object)
    return claim
      ? [
          {
            name: text(record(record(object).metadata).name),
            claim: `${claim.namespace}/${claim.name}`,
          },
        ]
      : []
  })
  const here = (reads.attachments ?? []).filter((entry) => entry.node === node)
  const shown = new Set<Attachment>()
  const stuck = pods.filter(isDeleting).map((pod): StuckLine => {
    const metadata = record(record(pod).metadata)
    const namespace = text(metadata.namespace)
    return {
      key: uidOf(pod),
      pod: { namespace, name: text(metadata.name) },
      left: true,
      facts: terminatingFacts(pod, now),
      volumes: podClaimsOf(pod).map(({ claim }) => {
        const volume = bound.find(
          (entry) => entry.claim === `${namespace}/${claim}`,
        )
        const attachment =
          volume && here.find((entry) => entry.volume === volume.name)
        if (attachment) shown.add(attachment)
        return [
          `PersistentVolumeClaim ${claim}`,
          ...(volume ? [`PersistentVolume ${volume.name}`] : []),
          ...(attachment ? [attachmentText(attachment)] : []),
        ].join(", ")
      }),
    }
  })
  return [
    ...stuck,
    ...here
      .filter((attachment) => !shown.has(attachment))
      .flatMap((attachment): StuckLine[] => {
        const claim = bound.find(
          ({ name }) => name === attachment.volume,
        )?.claim
        const users = pods.filter((pod) =>
          podClaimsOf(pod).some(
            (entry) =>
              `${text(record(record(pod).metadata).namespace)}/${entry.claim}` ===
              claim,
          ),
        )
        if (users.length > 0 && ready) return []
        const unsure =
          users.length > 0
            ? null
            : unsureText(attachment.volume, claim !== undefined, reads)
        const line: StuckLine = {
          key: `volume/${attachment.volume}`,
          pod: null,
          left: users.length === 0 && unsure === null,
          facts:
            users.length > 0
              ? [
                  `Used by ${users.map((pod) => text(record(record(pod).metadata).name)).join(", ")}, which ${users.length === 1 ? "is" : "are"} not being deleted`,
                ]
              : [unsure ?? "No pod on this node was found that uses it"],
          volumes: [
            [
              `PersistentVolume ${attachment.volume}`,
              ...(claim ? [`PersistentVolumeClaim ${claim}`] : []),
              attachmentText(attachment),
            ].join(", "),
          ],
        }
        return [line]
      }),
  ]
}
