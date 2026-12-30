// Splits a workload's child Pods by owner and revision, and summarizes the values used by tables
// and common-point text.
import { batchKindOf } from "@/domain/batch-kinds"
import { cellText } from "@/domain/columns"
import { isRecord, list, record, text } from "@/domain/json"
import { lastExitOf } from "@/domain/last-exit"
import { registryDigest, runTimesOf } from "@/domain/overview"
import { controllerOf } from "@/domain/owners"
import { type PodReason, podReason } from "@/domain/pod-trouble"
import { parseQuantity } from "@/domain/quantity"
import {
  apiGroupOf,
  type PodHealth,
  podHealth,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"
import {
  type Revision,
  type Revisions,
  revisionKeyOf,
  rolloutKindOf,
} from "@/domain/rollout"
import {
  formatCpu,
  formatMemory,
  type UsageCell,
  usageCell,
} from "@/domain/usage"

export interface WorkloadPod {
  row: ResourceRow
  // Whether confirmed by owner uid to be this workload's Pod. false means the owner cannot be
  // verified.
  owned: boolean
  health: PodHealth
  status: string
  ready: string
  // Whether being deleted.
  terminating: boolean
  // Whether finished (evicted Pods and finished Job Pods).
  finished: boolean
  // Why it is not ready.
  reason: PodReason | null
  node: string
  // Revision key. null if unknown.
  revision: string | null
  // Whether it is of the new revision. null if undecidable.
  isNew: boolean | null
  // The latest termination. If a container stays terminated, how it ended. "OOMKilled (app)". null
  // if none.
  lastExit: { text: string; finishedAt: string } | null
  // The time of the most recently started run among running containers. Empty if none.
  startedAt: string
  restarts: number | null
  images: { image: string; imageId: string }[]
}

export interface WorkloadPods {
  // Ordered failed, in-between, healthy, finished. Within each, the order the API server returned.
  pods: WorkloadPod[]
  // Number excluded for matching the selector but having a different owner.
  others: number
  // Number whose owner cannot be verified.
  unknown: number
  // Whether only the first part was read due to the limit.
  truncated: boolean
}

const RANK: Record<PodHealth, number> = {
  failing: 0,
  progressing: 1,
  ok: 2,
  done: 3,
}

const statusesOf = (pod: unknown) => {
  const status = record(record(pod).status)
  return [
    ...list(status.initContainerStatuses),
    ...list(status.containerStatuses),
  ].filter(isRecord)
}

// Whether the kind's owner can be verified by uid. For CRDs such as Argo CD Rollout, the Pod owner
// rules are unknown.
export function ownsPods(object: unknown): boolean {
  const { apiVersion, kind } = record(object)
  const group = apiGroupOf(text(apiVersion))
  return (
    rolloutKindOf(object) !== null ||
    (group === "apps" && kind === "ReplicaSet") ||
    // A PyTorchJob Pod's owner is the PyTorchJob itself. A JobSet Pod's owner is its child Job, so
    // not included here.
    ["Job", "PyTorchJob"].includes(batchKindOf(object) ?? "")
  )
}

// Whether it is the object's Pod. null means unverifiable. A Deployment Pod's owner is a
// ReplicaSet, so decide by the read ReplicaSets (replicaSets). A ReplicaSet not in the list may
// just be newly created, so do not decide it differs.
function ownership(
  object: unknown,
  pod: unknown,
  replicaSets: ResourceTable | null,
): boolean | null {
  if (!isRecord(pod) || !ownsPods(object)) return null
  const uid = text(record(record(object).metadata).uid)
  const owner = controllerOf(pod)
  if (!owner) return false
  if (rolloutKindOf(object) !== "Deployment") return owner.uid === uid
  if (owner.kind !== "ReplicaSet") return false
  const found = replicaSets?.rows.find(
    ({ object }) => text(record(record(object).metadata).uid) === owner.uid,
  )
  return found ? controllerOf(found.object)?.uid === uid : null
}

// Per container, the manifest image and the running image ID.
function imagesOf(
  pod: unknown,
  statuses: Record<string, unknown>[],
): WorkloadPod["images"] {
  const spec = record(record(pod).spec)
  return [...list(spec.containers), ...list(spec.initContainers)]
    .map(record)
    .map(({ name, image }) => ({
      image: text(image),
      imageId: text(statuses.find((status) => status.name === name)?.imageID),
    }))
}

// Error alone says nothing, so add the exit code.
function lastExitLine(pod: unknown): WorkloadPod["lastExit"] {
  const exit = lastExitOf(pod, { current: true })
  if (!exit) return null
  const { container, reason, exitCode, finishedAt } = exit
  const code =
    reason === "Error" && exitCode !== null ? `, exit code ${exitCode}` : ""
  return { text: `${reason}${code} (${container})`, finishedAt }
}

export function workloadPods(
  object: unknown,
  table: ResourceTable,
  replicaSets: ResourceTable | null,
  {
    newest,
    owned: listed = [],
  }: Pick<Revisions, "newest"> & Partial<Pick<Revisions, "owned">>,
): WorkloadPods {
  const kind = rolloutKindOf(object)
  const pods = table.rows.flatMap((row): (WorkloadPod | null)[] => {
    const pod = row.object
    const owned = ownership(object, pod, replicaSets)
    if (owned === false) return [null]
    const status = cellText(table, row, "Status")
    const ready = cellText(table, row, "Ready")
    const { phase } = record(record(pod).status)
    const revision = kind && revisionKeyOf(kind, pod)
    const statuses = statusesOf(pod)
    // The number in "13 (5m ago)". When it restarted is shown by the last termination time.
    const restarts = Number.parseInt(cellText(table, row, "Restarts"), 10)
    return [
      {
        row,
        owned: owned === true,
        health: podHealth(status, ready),
        status,
        ready,
        terminating:
          text(record(record(pod).metadata).deletionTimestamp) !== "",
        finished: phase === "Succeeded" || phase === "Failed",
        reason: podReason(pod),
        node: text(record(record(pod).spec).nodeName),
        revision,
        // Pods of an object recreated under the same name and Pods of revisions not yet in the read
        // list get no new/old decision.
        isNew:
          owned === null ||
          newest === null ||
          !revision ||
          (revision !== newest &&
            listed.length > 0 &&
            !listed.some(({ key }) => key === revision))
            ? null
            : revision === newest,
        lastExit: lastExitLine(pod),
        startedAt:
          statuses
            .map(({ state }) => runTimesOf(record(state).running).startedAt)
            .sort()
            .reverse()[0] ?? "",
        restarts: Number.isNaN(restarts) ? null : restarts,
        images: imagesOf(pod, statuses),
      },
    ]
  })
  const kept = pods.filter((pod) => pod !== null)
  return {
    pods: kept.sort((a, b) => RANK[a.health] - RANK[b.health]),
    others: pods.length - kept.length,
    unknown: kept.filter(({ owned }) => !owned).length,
    truncated: table.truncated,
  }
}

export interface RevisionRow
  extends Pick<Revision, "key" | "label" | "number" | "images"> {
  isNew: boolean
  ready: number
  // Number of running Pods (neither terminating nor finished).
  pods: number
  terminating: number
}

// Pods counted as replicas.
const isCounted = (pod: WorkloadPod) => !pod.terminating && !pod.finished

// Revisions with Pods, and the new revision. New revision first, the rest by newest number.
export function revisionRows(
  { owned, newest }: Revisions,
  { pods }: WorkloadPods,
): RevisionRow[] {
  const members = pods.filter((pod) => pod.owned && !pod.finished)
  const keys = new Set(members.flatMap(({ revision }) => revision ?? []))
  if (newest !== null) keys.add(newest)
  return [...keys]
    .map((key) => {
      const own = members.filter(({ revision }) => revision === key)
      const counted = own.filter(isCounted)
      const known = owned.find((revision) => revision.key === key)
      return {
        key,
        label: known?.label ?? key,
        number: known?.number ?? 0,
        images: known?.images ?? [],
        isNew: key === newest,
        ready: counted.filter(({ health }) => health === "ok").length,
        pods: counted.length,
        terminating: own.length - counted.length,
      }
    })
    .sort((a, b) => Number(b.isNew) - Number(a.isNew) || b.number - a.number)
}

// Number of ready Pods among updated ones.
export const readyUpdated = ({ pods }: WorkloadPods): number =>
  pods.filter(
    (pod) =>
      pod.owned && isCounted(pod) && pod.isNew === true && pod.health === "ok",
  ).length

// Whether to mark new and old. With no old-revision Pod, every row would get the same mark, so
// none.
export const hasOldPods = ({ pods }: WorkloadPods): boolean =>
  pods.some(({ isNew }) => isNew === false)

const shortDigest = (digest: string) => `${digest.slice(0, 19)}…`

// Values common to all failing Pods and absent from every healthy Pod (including successfully
// finished). Writes only counted facts, not causes. null when there are Pods with unverifiable
// owners or the list is cut off, since "no Pod has it" cannot be said.
export function sharedByFailing(
  { pods, unknown, truncated }: WorkloadPods,
  { owned }: Pick<Revisions, "owned">,
): string | null {
  const current = pods.filter(({ terminating }) => !terminating)
  const failing = current.filter(({ health }) => health === "failing")
  const healthy = current.filter(
    ({ health }) => health === "ok" || health === "done",
  )
  if (unknown > 0 || truncated || failing.length < 2 || healthy.length === 0)
    return null
  const only = <T>(valuesOf: (pod: WorkloadPod) => T[]): T[] =>
    [...new Set(valuesOf(failing[0]))].filter(
      (value) =>
        failing.every((pod) => valuesOf(pod).includes(value)) &&
        !healthy.some((pod) => valuesOf(pod).includes(value)),
    )
  const revisions = only(({ revision }) =>
    owned.filter(({ key }) => key === revision).map(({ label }) => label),
  )
  const images = only(({ images }) => images.map(({ image }) => image))
  // Different revisions naturally have different images, and different images different digests, so
  // not repeated.
  const facts = [
    ...only(({ node }) => (node ? [node] : [])).map((node) => `run on ${node}`),
    ...revisions.map((label) => `use revision ${label}`),
    ...(revisions.length > 0
      ? []
      : [
          ...images.map((image) => `use image ${image}`),
          ...only(({ images }) =>
            images.flatMap(({ image, imageId }) => {
              const digest = registryDigest(imageId)
              return digest ? [`${shortDigest(digest)} for ${image}`] : []
            }),
          )
            .filter(
              (value) =>
                !images.some((image) => value.endsWith(` for ${image}`)),
            )
            .map((value) => `use image ID ${value}`),
        ]),
  ]
  if (facts.length === 0) return null
  const last = facts[facts.length - 1]
  const joined =
    facts.length === 1 ? last : `${facts.slice(0, -1).join(", ")} and ${last}`
  return `All ${failing.length} failing pods ${joined}. No healthy pod does${facts.length > 1 ? " either" : ""}.`
}

const NAME_LIMIT = 20
const podNames = (names: string[]) =>
  names.length > NAME_LIMIT
    ? `${names.slice(0, NAME_LIMIT).join(", ")}, and ${names.length - NAME_LIMIT} more`
    : names.join(", ")
const podCount = (count: number) => `${count} ${count === 1 ? "pod" : "pods"}`

// Pods per ID per image. IDs not in digest form are split by their value. comparable are IDs that
// can be compared (registry digest form).
function podsByImageId(pods: readonly WorkloadPod[]) {
  const byImage = new Map<string, Map<string, WorkloadPod[]>>()
  const comparable = new Set<string>()
  for (const pod of pods) {
    if (!pod.owned || pod.finished) continue
    for (const { image, imageId } of pod.images) {
      // A digest-pinned image cannot differ.
      if (!imageId || image.includes("@")) continue
      const ids = byImage.get(image) ?? new Map<string, WorkloadPod[]>()
      const digest = registryDigest(imageId)
      const id = digest || imageId
      if (digest) comparable.add(digest)
      const same = ids.get(id) ?? []
      if (!same.includes(pod)) same.push(pod)
      byImage.set(image, ids.set(id, same))
    }
  }
  return { byImage, comparable }
}

// Digests per Pod (row.key) only when Pods have different digests despite the same image string.
// With two or more differing images, add which image.
export function differingDigests(
  pods: readonly WorkloadPod[],
): Map<string, string> {
  const { byImage, comparable } = podsByImageId(pods)
  const differing = [...byImage].flatMap(([image, ids]) => {
    const digests = [...ids].filter(([id]) => comparable.has(id))
    return digests.length > 1 ? [{ image, digests }] : []
  })
  const found = new Map<string, string[]>()
  for (const { image, digests } of differing)
    for (const [id, same] of digests)
      for (const { row } of same)
        found.set(row.key, [
          ...(found.get(row.key) ?? []),
          differing.length > 1
            ? `${image.slice(image.lastIndexOf("/") + 1)} ${shortDigest(id)}`
            : shortDigest(id),
        ])
  return new Map([...found].map(([key, parts]) => [key, parts.join(", ")]))
}

// Pods running different digests despite the same image string. Only values in registry digest form
// are compared. The same contents can have several digests, so do not say the contents differ.
export function imageIdNotes({ pods, truncated }: WorkloadPods): string[] {
  const { byImage, comparable } = podsByImageId(pods)
  const notes = [...byImage].flatMap(([image, ids]) => {
    if (ids.size < 2) return []
    const digests = [...ids].filter(([id]) => comparable.has(id))
    const other = new Set(
      [...ids]
        .filter(([id]) => !comparable.has(id))
        .flatMap(([, same]) => same),
    )
    return [
      ...(digests.length > 1
        ? [
            `${digests.length} image IDs for ${image}: ${digests
              .map(
                ([id, same]) =>
                  `${shortDigest(id)} on ${podCount(same.length)} (${podNames(same.map(({ row }) => row.name))})`,
              )
              .join(", ")}.`,
          ]
        : []),
      ...(other.size > 0
        ? [
            `${podCount(other.size)} of ${image} ${other.size === 1 ? "reports" : "report"} an image ID that cannot be compared.`,
          ]
        : []),
    ]
  })
  return notes.length > 0 && truncated
    ? [...notes, "Image IDs were compared only in the pods that were read."]
    : notes
}

export interface PodUsageView {
  cell: UsageCell
  // Which container and which quantity ("app memory").
  caption: string
  // Share of limits. null if no container has limits.
  ratio: number | null
  // Total Pod memory (bytes).
  memory: number
}

// Usage of the container nearest limits. With no limits anywhere, the Pod's total memory. metrics
// is PodMetrics. If only unmeasured containers have limits, closeness is unknown, so null.
export function podUsageOf(
  pod: unknown,
  metrics: unknown,
): PodUsageView | null {
  const spec = record(record(pod).spec)
  // Ordinary init containers finish first, so not included.
  const containers = [
    ...list(spec.containers),
    ...list(spec.initContainers).filter(
      (container) => record(container).restartPolicy === "Always",
    ),
  ].map(record)
  const measured = list(record(metrics).containers).map(record)
  if (measured.length === 0) return null
  const memory = measured.reduce(
    (sum, { usage }) => sum + (parseQuantity(record(usage).memory) ?? 0),
    0,
  )
  const quantity = (
    container: Record<string, unknown>,
    from: "requests" | "limits",
    name: "cpu" | "memory",
  ) => {
    const value = parseQuantity(record(record(container.resources)[from])[name])
    // CPU is normalized to millicores. 0 is the same as unspecified.
    return value ? value * (name === "cpu" ? 1000 : 1) : null
  }
  const limited = containers.flatMap((container) =>
    (["cpu", "memory"] as const).flatMap((name) => {
      const limit = quantity(container, "limits", name)
      return limit === null ? [] : [{ container, name, limit }]
    }),
  )
  if (limited.length === 0) {
    const requests = containers.map((container) =>
      quantity(container, "requests", "memory"),
    )
    const request = requests.some((value) => value !== null)
      ? requests.reduce<number>((sum, value) => sum + (value ?? 0), 0)
      : null
    return {
      cell: usageCell(memory, request, null, formatMemory),
      caption: "memory, no limits",
      ratio: null,
      memory,
    }
  }
  const nearest = limited
    .flatMap(({ container, name, limit }) => {
      const used = parseQuantity(
        record(measured.find((entry) => entry.name === container.name)?.usage)[
          name
        ],
      )
      if (used === null) return []
      const usage = name === "cpu" ? used * 1000 : used
      return [{ container, name, limit, usage, ratio: usage / limit }]
    })
    .sort((a, b) => b.ratio - a.ratio)[0]
  if (!nearest) return null
  const { container, name, limit, usage, ratio } = nearest
  return {
    cell: usageCell(
      usage,
      quantity(container, "requests", name),
      limit,
      name === "cpu" ? formatCpu : formatMemory,
    ),
    caption: `${text(container.name)} ${name === "cpu" ? "CPU" : "memory"}`,
    ratio,
    memory,
  }
}
