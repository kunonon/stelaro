// Matches the workloads of two places (cluster and namespace) by kind and name.
import { list, record, text } from "@/domain/json"
import { registryDigest } from "@/domain/overview"
import {
  kindKey,
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceRow,
} from "@/domain/resource"

export const COMPARED_KINDS: readonly ResourceKind[] = [
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "CronJob",
].flatMap((name) => RESOURCE_KINDS.filter(({ kind }) => kind === name))

const POD_TEMPLATES = ["spec/template", "spec/jobTemplate/spec/template"]

export const COMPARED_FIELDS = [
  "metadata/uid",
  "metadata/namespace",
  "spec/replicas",
  "spec/selector",
  ...POD_TEMPLATES.flatMap((template) =>
    ["containers", "initContainers"].flatMap((field) => [
      `${template}/spec/${field}/name`,
      `${template}/spec/${field}/image`,
    ]),
  ),
]

// The result read per kind. complete is whether that kind was read to the end.
export interface KindRows {
  kind: ResourceKind
  rows: readonly ResourceRow[]
  complete: boolean
}

export interface ContainerImage {
  container: string
  image: string
}

export interface WorkloadSide {
  images: ContainerImage[]
  // DaemonSet and CronJob have no fixed count, so null.
  replicas: number | null
  object: unknown
}

export interface ComparedWorkload {
  key: string
  kind: ResourceKind
  name: string
  left: WorkloadSide | null
  right: WorkloadSide | null
  // unknown means it is not found on one side, but since that side's kind was not read to the end,
  // it cannot be said to be absent.
  state: "same" | "different" | "only-left" | "only-right" | "unknown"
  // When different, which parts differ.
  images: boolean
  replicas: boolean
}

export function compareWorkloads(
  left: readonly KindRows[],
  right: readonly KindRows[],
): ComparedWorkload[] {
  return COMPARED_KINDS.flatMap((kind) => {
    const here = sideOf(left, kind)
    const there = sideOf(right, kind)
    return [...new Set([...here.rows.keys(), ...there.rows.keys()])]
      .sort()
      .map((name) =>
        compared(
          kind,
          name,
          here.rows.get(name) ?? null,
          there.rows.get(name) ?? null,
          { left: here.complete, right: there.complete },
        ),
      )
  })
}

function sideOf(read: readonly KindRows[], kind: ResourceKind) {
  const found = read.find((entry) => kindKey(entry.kind) === kindKey(kind))
  return {
    rows: new Map(
      found?.rows.map((row) => [row.name, workloadSide(kind, row)]),
    ),
    complete: found?.complete ?? false,
  }
}

function workloadSide(kind: ResourceKind, row: ResourceRow): WorkloadSide {
  const spec = record(record(row.object).spec)
  const template = record(
    kind.kind === "CronJob"
      ? record(record(spec.jobTemplate).spec).template
      : spec.template,
  )
  const pod = record(template.spec)
  const scaled = kind.kind === "Deployment" || kind.kind === "StatefulSet"
  return {
    images: [...list(pod.initContainers), ...list(pod.containers)]
      .map(record)
      .map(({ name, image }) => ({
        container: text(name),
        image: text(image),
      })),
    replicas: !scaled
      ? null
      : typeof spec.replicas === "number"
        ? spec.replicas
        : 1,
    object: row.object,
  }
}

function compared(
  kind: ResourceKind,
  name: string,
  left: WorkloadSide | null,
  right: WorkloadSide | null,
  complete: { left: boolean; right: boolean },
): ComparedWorkload {
  const base = { key: `${kind.kind}/${name}`, kind, name, left, right }
  if (!left || !right) {
    const known = left ? complete.right : complete.left
    return {
      ...base,
      state: !known ? "unknown" : left ? "only-left" : "only-right",
      images: false,
      replicas: false,
    }
  }
  // Order does not affect behavior, so compare by container name.
  const imagesKey = (side: WorkloadSide) =>
    side.images
      .map(({ container, image }) => `${container}\n${image}`)
      .sort()
      .join("\n\n")
  const images = imagesKey(left) !== imagesKey(right)
  const replicas = left.replicas !== right.replicas
  return {
    ...base,
    state: images || replicas ? "different" : "same",
    images,
    replicas,
  }
}

export const RUNNING_FIELDS = [
  "status/phase",
  "spec/containers/name",
  "spec/containers/image",
  "spec/initContainers/name",
  "spec/initContainers/image",
  "status/containerStatuses/name",
  "status/containerStatuses/imageID",
  "status/initContainerStatuses/name",
  "status/initContainerStatuses/imageID",
]

// The images running in one container. digests are sha256 values. IDs in an incomparable form
// (unreadable) are not included.
export interface RunningImage {
  container: string
  image: string
  digests: string[]
  unreadable: boolean
}

// Collects digests per container from the Pod list. While old and new images are mixed in the same
// container, splits by image.
export function runningImages(pods: readonly unknown[]): RunningImage[] {
  const found = new Map<string, RunningImage>()
  for (const pod of pods) {
    const { spec, status } = record(pod)
    const statuses = [
      ...list(record(status).initContainerStatuses),
      ...list(record(status).containerStatuses),
    ].map(record)
    const containers = [
      ...list(record(spec).initContainers),
      ...list(record(spec).containers),
    ].map(record)
    for (const { name, image } of containers) {
      const id = text(statuses.find((entry) => entry.name === name)?.imageID)
      // A container not yet pulled has no ID.
      if (id === "") continue
      const key = `${text(name)}\n${text(image)}`
      const entry = found.get(key) ?? {
        container: text(name),
        image: text(image),
        digests: [],
        unreadable: false,
      }
      const digest = registryDigest(id)
      if (digest === "") entry.unreadable = true
      else if (!entry.digests.includes(digest)) entry.digests.push(digest)
      found.set(key, entry)
    }
  }
  return [...found.values()]
}

// Image name and tag. The registry and intermediate path can differ per environment, so they are
// removed. null for ones pinned by digest.
function taggedName(image: string): string | null {
  if (image.includes("@")) return null
  const name = image.slice(image.lastIndexOf("/") + 1)
  return name.includes(":") ? name : `${name}:latest`
}

// Names of containers running with different digests despite the same tag.
export function retaggedContainers(
  left: readonly RunningImage[],
  right: readonly RunningImage[],
): string[] {
  const names = left.flatMap((own) => {
    const tag = taggedName(own.image)
    if (tag === null || own.digests.length === 0) return []
    const differs = right.some(
      (other) =>
        other.container === own.container &&
        taggedName(other.image) === tag &&
        other.digests.length > 0 &&
        // One side may be mid-rollout and have two, so treat as different only when none overlap.
        !other.digests.some((digest) => own.digests.includes(digest)),
    )
    return differs ? [own.container] : []
  })
  return [...new Set(names)]
}
