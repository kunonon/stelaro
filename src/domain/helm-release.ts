// Helm releases. The history is stored one revision per Secret labeled owner=helm. The list is
// built from labels alone. The contents (chart, values, manifest) are decoded by Rust, which masks
// secrets before passing them on.
import { type FieldChange, fieldChanges } from "@/domain/field-changes"
import { list, record, text } from "@/domain/json"
import {
  apiGroupOf,
  type ResourceKind,
  type ResourceRef,
  resourceRefOf,
} from "@/domain/resource"

export const HELM_STORE_KIND: ResourceKind = {
  group: "",
  version: "v1",
  plural: "secrets",
  kind: "Secret",
  namespaced: true,
  label: "Secrets",
}
export const HELM_SELECTOR = "owner=helm"
export const historySelector = (name: string) => `${HELM_SELECTOR},name=${name}`
// Metadata only. The Secret body is around 1 MB each.
export const HELM_FIELDS: readonly string[] = [
  "metadata/name",
  "metadata/namespace",
  "metadata/uid",
  "metadata/labels",
  "metadata/creationTimestamp",
]

export interface HelmRevision {
  uid: string
  // Name of the Secret that stores the revision.
  secret: string
  // Where the Secret is. It can differ from the namespace the resources went into (the namespace of
  // HelmContent).
  namespace: string
  name: string
  revision: number
  // The status Helm wrote (deployed, failed, pending-upgrade and so on).
  status: string
  updatedAt: string
}

export interface HelmRelease {
  key: string
  namespace: string
  name: string
  latest: HelmRevision
  // When the latest revision is not deployed, the revision still deployed. Null if none.
  deployed: number | null
}

export interface HelmChart {
  name: string
  version: string
  appVersion: string | null
}

export interface HelmResource {
  apiVersion: string
  kind: string
  // The namespace written in the manifest. Null if not written.
  namespace: string | null
  name: string
  // For a hook, when it runs. Null if not a hook.
  hook: readonly string[] | null
}

export interface HelmContent {
  namespace: string
  chart: HelmChart | null
  description: string
  // The values passed. Null if none were passed.
  values: unknown
  resources: readonly HelmResource[]
  // Number of documents in the manifest that could not be decoded.
  unparsed: number
}

export interface HelmChange {
  resource: HelmResource
  // Null if not in one of the revisions.
  before: unknown
  after: unknown
}

export interface HelmComparison {
  values: readonly [unknown, unknown]
  // Only resources that differ.
  changes: readonly HelmChange[]
  unchanged: number
  unparsed: readonly [number, number]
}

// The result of decoding a Secret that was read. problem is why it could not be decoded.
export interface HelmDecoded<T> {
  content: T | null
  problem: string | null
}

function revisionOf(object: unknown): HelmRevision | null {
  const metadata = record(record(object).metadata)
  const labels = record(metadata.labels)
  const [name, version] = [text(labels.name), text(labels.version)]
  if (name === "" || !/^[1-9]\d*$/.test(version)) return null
  // createdAt is set on creation and modifiedAt on rewrite. Both are UNIX seconds.
  const seconds = [labels.modifiedAt, labels.createdAt]
    .map(text)
    .find((label) => /^\d{1,11}$/.test(label))
  return {
    uid: text(metadata.uid),
    secret: text(metadata.name),
    namespace: text(metadata.namespace),
    name,
    revision: Number(version),
    status: text(labels.status) || "unknown",
    updatedAt: seconds
      ? new Date(Number(seconds) * 1000).toISOString()
      : text(metadata.creationTimestamp),
  }
}

// Revisions, newest first. unreadable is the number of Secrets whose name or number could not be
// read from labels.
export function revisionsOf(objects: readonly unknown[]): {
  revisions: HelmRevision[]
  unreadable: number
} {
  const revisions = objects
    .flatMap((object) => revisionOf(object) ?? [])
    .sort((a, b) => b.revision - a.revision)
  return { revisions, unreadable: objects.length - revisions.length }
}

export function releasesOf(objects: readonly unknown[]): {
  releases: HelmRelease[]
  unreadable: number
} {
  const { revisions, unreadable } = revisionsOf(objects)
  const releases = new Map<string, HelmRelease>()
  for (const revision of revisions) {
    const { namespace, name } = revision
    const key = `${namespace}/${name}`
    const known = releases.get(key)
    if (!known)
      releases.set(key, {
        key,
        namespace,
        name,
        latest: revision,
        deployed: null,
      })
    else if (
      revision.status === "deployed" &&
      known.latest.status !== "deployed" &&
      known.deployed === null
    )
      known.deployed = revision.revision
  }
  return {
    releases: [...releases.values()].sort(
      (a, b) =>
        a.name.localeCompare(b.name) || a.namespace.localeCompare(b.namespace),
    ),
    unreadable,
  }
}

export function filterReleases(
  releases: readonly HelmRelease[],
  filter: string,
): readonly HelmRelease[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length === 0
    ? releases
    : releases.filter(({ name, namespace, latest }) => {
        const text = `${name} ${namespace} ${latest.status}`.toLowerCase()
        return words.every((word) => text.includes(word))
      })
}

// The status mark. The text is shown as Helm wrote it.
export const statusTone = (status: string) =>
  status === "deployed"
    ? "ok"
    : status === "failed"
      ? "failing"
      : status.startsWith("pending-") || status === "uninstalling"
        ? "progressing"
        : "done"

// The location of a resource. One without a namespace goes into the release namespace. If it is not
// in the kind list (the CRD is gone, or the list cannot be read), whether it is a namespaced kind
// is unknown, so null.
export const releaseRefOf = (
  kinds: readonly ResourceKind[],
  { apiVersion, kind, namespace, name }: HelmResource,
  releaseNamespace: string,
): ResourceRef | null =>
  name === ""
    ? null
    : resourceRefOf(kinds, {
        group: apiGroupOf(apiVersion),
        kind,
        namespace: namespace ?? releaseNamespace,
        name,
      })

// same is something that makes no difference to the cluster, such as whether a field written as
// null is present.
export type ResourceChangeKind =
  | "added"
  | "removed"
  | "changed"
  | "labels"
  | "same"

// Labels that change just by bumping the chart version.
const VERSION_LABELS = new Set([
  "helm.sh/chart",
  "app.kubernetes.io/version",
  "chart",
])

const isVersionLabel = ({ path }: FieldChange) =>
  path.length > 1 &&
  path[path.length - 2] === "labels" &&
  VERSION_LABELS.has(String(path[path.length - 1]))

export function changeKindOf({
  before,
  after,
}: HelmChange): ResourceChangeKind {
  if (before === null) return "added"
  if (after === null) return "removed"
  const changes = fieldChanges(before, after)
  if (changes.length === 0) return "same"
  return changes.every(isVersionLabel) ? "labels" : "changed"
}

// The location of the release a HelmRelease (Flux) creates. When it cannot be decided from the
// cluster, a sentence with the reason.
export function helmReleaseTarget(
  object: unknown,
): { namespace: string; name: string } | { reason: string } {
  const { metadata, spec, status } = record(object)
  const { name, namespace } = record(metadata)
  const {
    kubeConfig,
    releaseName,
    targetNamespace,
    storageNamespace: wanted,
  } = record(spec)
  if (kubeConfig)
    return {
      reason:
        "This release is installed in another cluster (spec.kubeConfig), so it can't be opened here.",
    }
  const { history, storageNamespace } = record(status)
  const place = text(storageNamespace) || text(wanted) || text(namespace)
  const installed = text(record(list(history)[0]).name)
  if (installed) return { namespace: place, name: installed }
  const composed =
    text(releaseName) ||
    [text(targetNamespace), text(name)].filter(Boolean).join("-")
  // helm-controller shortens a longer name with a hash.
  return composed.length > 53
    ? {
        reason:
          "The release name is longer than 53 characters, so Flux shortens it. It is known only after the release is installed.",
      }
    : { namespace: place, name: composed }
}
