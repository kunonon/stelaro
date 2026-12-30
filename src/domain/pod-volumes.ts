// Per PersistentVolumeClaim a Pod uses: the PersistentVolume, the attached Node and what may keep
// it from starting.
import { isRecord, list, record, text } from "@/domain/json"
import { nodeSelectorMatches, nodeSelectorText } from "@/domain/node-selector"
import { type Check, isFinished } from "@/domain/references"
import type { LinkedText, RelatedRef } from "@/domain/resource"
import {
  type Attachment,
  claimOf,
  claimPodText,
  claimTone,
  isShared,
  type NodePlace,
  nodePlaceOf,
  podsUsing,
  type Volume,
  volumeOf,
} from "@/domain/storage"

export interface PodClaim {
  // The volume name in the Pod.
  volume: string
  claim: string
}

// An ephemeral PersistentVolumeClaim is created as "Pod name-volume name".
export function podClaimsOf(pod: unknown): PodClaim[] {
  const { metadata, spec } = record(pod)
  return list(record(spec).volumes)
    .filter(isRecord)
    .flatMap(({ name, persistentVolumeClaim, ephemeral }) => {
      const claim = isRecord(ephemeral)
        ? `${text(record(metadata).name)}-${text(name)}`
        : text(record(persistentVolumeClaim).claimName)
      return claim ? [{ volume: text(name), claim }] : []
    })
}

// What was read about one PersistentVolumeClaim. volume is null if not yet bound.
export interface ClaimRead {
  claim: Check
  volume: Check | null
}

const UNREAD: ClaimRead = { claim: { state: "unchecked" }, volume: null }

// What was read by list. If items is null, not yet read (error empty) or unreadable.
export interface Listed<T> {
  items: readonly T[] | null
  error: string
  truncated: boolean
}

export interface PlacedClaim extends PodClaim {
  // PersistentVolume name. Empty if none yet or unreadable.
  name: string
  read: ClaimRead
  accessModes: string[]
  details: Volume | null
}

export const placedClaims = (
  pod: unknown,
  reads: Readonly<Record<string, ClaimRead>>,
): PlacedClaim[] =>
  podClaimsOf(pod).map((entry) => {
    const read = reads[entry.claim] ?? UNREAD
    const claim =
      read.claim.state === "found" ? claimOf(read.claim.object) : null
    return {
      ...entry,
      read,
      name: claim?.volume ?? "",
      accessModes: claim?.accessModes ?? [],
      details:
        read.volume?.state === "found" ? volumeOf(read.volume.object) : null,
    }
  })

// Some Pods use the same PersistentVolumeClaim in multiple volumes. One entry each, used for
// per-PersistentVolumeClaim sentences.
export const distinctClaims = <T extends PodClaim>(entries: readonly T[]) => [
  ...new Map(entries.map((entry) => [entry.claim, entry])).values(),
]

// Those whose attached Node is looked up by VolumeAttachment. hostPath, local and NFS do not attach
// or detach.
export const isAttachable = ({ name, details }: PlacedClaim): boolean =>
  name !== "" && !details?.location

export const nodeNameOf = (pod: unknown): string =>
  text(record(record(pod).spec).nodeName)

// Whether the Pod's Node is not decided yet.
export const isUnassigned = (pod: unknown): boolean =>
  record(record(pod).status).phase === "Pending" && nodeNameOf(pod) === ""

const ofVolume = (
  { name }: PlacedClaim,
  attachments: Listed<Attachment> | null,
) => (attachments?.items ?? []).filter(({ volume }) => volume === name)

// The Node, when attached only to a Node other than the Pod's. In-progress or failed attachments
// (attached false) are not counted.
export function attachedElsewhere(
  pod: unknown,
  placed: PlacedClaim,
  attachments: Listed<Attachment> | null,
): string[] {
  const own = nodeNameOf(pod)
  // The volume of a finished Pod may be attached to the Node of the next Pod using it.
  if (isFinished(pod)) return []
  if (!own || !isAttachable(placed) || isShared(placed.accessModes)) return []
  const nodes = ofVolume(placed, attachments).flatMap(({ attached, node }) =>
    attached ? [node] : [],
  )
  return nodes.includes(own) ? [] : nodes
}

export interface VolumeLine {
  key: string
  volume: string
  claim: string
  // The state, and why it could not be read.
  status: string
  // The mark on the state. Null if no problem or unread.
  tone: "progressing" | "failing" | "idle" | null
  // The problem shown in the heading. For finished Pods, a missing target is not a problem.
  missing: boolean
  volumeMissing: boolean
  volumeName: string
  volumeNote: string
  accessModes: string[]
  attached: string
}

// The sentence of the check result. Distinguishes absent from unreadable.
function checkText(check: Check): string {
  switch (check.state) {
    case "missing":
      return "Not found"
    case "unknown":
      return `Could not read: ${check.reason}`
    case "found":
      return ""
    default:
      return "Reading…"
  }
}

export function volumeLine(
  placed: PlacedClaim,
  attachments: Listed<Attachment> | null,
  finished = false,
): VolumeLine {
  const { volume, claim: name, read, accessModes, details } = placed
  const claim = read.claim.state === "found" ? claimOf(read.claim.object) : null
  const missing = !finished && read.claim.state === "missing"
  const tone = claim ? claimTone(claim) : missing ? "failing" : null
  return {
    key: volume,
    volume,
    claim: name,
    status: claim
      ? claim.deleting
        ? "Terminating"
        : claim.phase || "Unknown"
      : checkText(read.claim),
    tone: tone === "ok" ? null : tone,
    missing,
    volumeMissing: !finished && read.volume?.state === "missing",
    volumeName: placed.name,
    volumeNote: placed.name && read.volume ? checkText(read.volume) : "",
    accessModes,
    attached: attachedText(placed, details, attachments),
  }
}

function attachedText(
  placed: PlacedClaim,
  details: Volume | null,
  attachments: Listed<Attachment> | null,
): string {
  if (!placed.name) return "—"
  if (details?.location)
    return details.location.kind === "nfs"
      ? "Not needed (NFS)"
      : "Not needed (on the node)"
  if (!attachments || (attachments.items === null && !attachments.error))
    return "Reading…"
  const found = ofVolume(placed, attachments)
  if (found.length === 0)
    return attachments.error || attachments.truncated
      ? "Can't tell"
      : "No attachment found"
  // The attached Node is written first. Placed after, it reads as also attaching there.
  const on = found.filter(({ attached }) => attached)
  const going = found.filter(({ attached }) => !attached)
  return [
    ...on.map(({ node }) => node),
    ...going.map(
      ({ node }) => `${on.length > 0 ? "attaching" : "Attaching"} to ${node}`,
    ),
  ].join(", ")
}

const nodeRef = (name: string): RelatedRef => ({
  group: "",
  kind: "Node",
  namespace: null,
  name,
})

export interface VolumeTrouble {
  claim: string
  lines: LinkedText[]
}

const NODE_STATE: Record<NodePlace["ready"], string> = {
  Ready: " is Ready.",
  "Not ready": " is not Ready.",
  Unknown: " does not report whether it is Ready.",
}

// The sentences about volumes attached to another Node or failing to attach or detach. nodes are
// the results of reading each attached Node. pods are Pods in the same namespace.
export function volumeTrouble(
  pod: unknown,
  placed: PlacedClaim,
  attachments: Listed<Attachment> | null,
  {
    nodes,
    pods,
  }: {
    nodes: Readonly<Record<string, Check>>
    pods: Listed<unknown> | null
  },
): VolumeTrouble | null {
  if (isFinished(pod)) return null
  const elsewhere = attachedElsewhere(pod, placed, attachments)
  const lines: LinkedText[] = []
  if (elsewhere.length > 0) {
    lines.push([
      { text: `${placed.name} is attached to ` },
      ...elsewhere.flatMap((name, at) => [
        ...(at > 0 ? [{ text: ", " }] : []),
        { text: name, target: nodeRef(name) },
      ]),
      { text: ", but this Pod is on " },
      { text: nodeNameOf(pod), target: nodeRef(nodeNameOf(pod)) },
      { text: "." },
    ])
    for (const name of elsewhere) {
      const check = nodes[name]
      if (check?.state === "found")
        lines.push([
          { text: `${name}${NODE_STATE[nodePlaceOf(check.object).ready]}` },
        ])
      else if (check?.state === "missing")
        lines.push([{ text: `Node ${name} no longer exists.` }])
      else if (check?.state === "unknown")
        lines.push([{ text: `Could not read node ${name}: ${check.reason}` }])
    }
    lines.push(...otherPods(pod, placed.claim, pods), [
      {
        text: "An attachment alone does not show that anything is still writing to the volume.",
        muted: true,
      },
    ])
  }
  for (const { node, attached, attachError, detachError } of ofVolume(
    placed,
    attachments,
  )) {
    if (attachError && !attached)
      lines.push([
        { text: `Could not attach ${placed.name} to ${node}: ${attachError}` },
      ])
    if (detachError)
      lines.push([
        {
          text: `Could not detach ${placed.name} from ${node}: ${detachError}`,
        },
      ])
  }
  return lines.length > 0 ? { claim: placed.claim, lines } : null
}

function otherPods(
  pod: unknown,
  claim: string,
  pods: Listed<unknown> | null,
): LinkedText[] {
  if (!pods) return []
  if (!pods.items)
    return pods.error
      ? [[{ text: `Could not read the Pods that use ${claim}: ${pods.error}` }]]
      : []
  const { name, namespace } = record(record(pod).metadata)
  const users = podsUsing(claim, pods.items).filter(
    (user) => user.name !== text(name),
  )
  const where = new Map(
    pods.items.map((item) => [
      text(record(record(item).metadata).name),
      nodeNameOf(item),
    ]),
  )
  if (users.length === 0)
    return pods.truncated
      ? []
      : [[{ text: `No other Pod in this namespace uses ${claim}.` }]]
  return [
    [
      { text: `Other Pods that use ${claim}: ` },
      ...users.flatMap((user, at) => {
        const node = where.get(user.name)
        return [
          ...(at > 0 ? [{ text: ", " }] : []),
          {
            text: user.name,
            target: {
              group: "",
              kind: "Pod",
              namespace: text(namespace) || null,
              name: user.name,
            },
          },
          {
            text: `${claimPodText(user).slice(user.name.length)}${node ? ` on ${node}` : ""}`,
          },
        ]
      }),
    ],
  ]
}

export interface NodeFit extends NodePlace {
  // PersistentVolumeClaims matching the conditions. If only one has conditions, the UI makes no
  // column of it.
  fits: string[]
}

export interface VolumeNodes {
  // The Node conditions PersistentVolumes require.
  conditions: { claim: string; text: string }[]
  // Nodes matching any condition. Null if unread.
  rows: NodeFit[] | null
}

// For a Pod whose Node is not decided, Nodes matching PersistentVolume conditions. CPU and other
// conditions are not considered.
export function volumeNodes(
  placed: readonly PlacedClaim[],
  nodes: readonly NodePlace[] | null,
): VolumeNodes | null {
  const limited = distinctClaims(placed).flatMap(({ claim, details }) => {
    const text = details ? nodeSelectorText(details.nodeSelector) : ""
    return text ? [{ claim, text, selector: details?.nodeSelector }] : []
  })
  if (limited.length === 0) return null
  return {
    conditions: limited.map(({ claim, text }) => ({ claim, text })),
    rows:
      nodes
        ?.map((node) => ({
          ...node,
          fits: limited
            .filter(({ selector }) => nodeSelectorMatches(selector, node))
            .map(({ claim }) => claim),
        }))
        .filter(({ fits }) => fits.length > 0)
        .sort((a, b) => b.fits.length - a.fits.length) ?? null,
  }
}
