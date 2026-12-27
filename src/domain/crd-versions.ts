// The state of CustomResourceDefinition versions, and the writers that last wrote each version.
// Writers are past records in metadata.managedFields; whether they still use that version is
// unknown. Users that only read leave nothing.
import { isRecord, list, record, text, texts } from "@/domain/json"
import { fieldManagersOf } from "@/domain/managed-fields"
import type { ResourceKind, ResourceRow } from "@/domain/resource"

export const CRD_GROUP = "apiextensions.k8s.io"

export interface CrdVersion {
  name: string
  served: boolean
  storage: boolean
  deprecated: boolean
  // The deprecationWarning written on the version. Empty if none.
  warning: string
  // Whether it remains in status.storedVersions (etcd may hold objects stored in this version's
  // form).
  stored: boolean
}

export function crdVersionsOf(object: unknown): CrdVersion[] {
  const stored = texts(record(record(object).status).storedVersions)
  return list(record(record(object).spec).versions)
    .filter(isRecord)
    .map((version) => ({
      name: text(version.name),
      served: version.served === true,
      storage: version.storage === true,
      deprecated: version.deprecated === true,
      warning: text(version.deprecationWarning),
      stored: stored.includes(text(version.name)),
    }))
}

// The kind used when reading the CRD's resources. Reads with the storage version, or if that
// version is not served, with the first served version.
// null if no version is served.
export function crdListKind(object: unknown): ResourceKind | null {
  const spec = record(record(object).spec)
  const names = record(spec.names)
  const versions = crdVersionsOf(object)
  const version =
    versions.find(({ served, storage }) => served && storage) ??
    versions.find(({ served }) => served)
  const plural = text(names.plural)
  const kind = text(names.kind)
  if (!version || !plural || !kind) return null
  return {
    group: text(spec.group),
    version: version.name,
    plural,
    kind,
    namespaced: spec.scope === "Namespaced",
    label: kind,
  }
}

export interface Writer {
  // The tuple of version, writer name and subresource.
  version: string
  manager: string
  subresource: string
  // The last time written by this tuple. Empty if not recorded.
  last: string
  resources: { namespace: string | null; name: string }[]
}

export interface LastWriters {
  writers: Writer[]
  // The number of resources read, and how many of them have no write record.
  total: number
  unrecorded: number
}

const after = (a: string, b: string): boolean =>
  (Date.parse(a) || 0) > (Date.parse(b) || 0)

// The object in rows has metadata.managedFields.
export function lastWriters(
  rows: readonly Pick<ResourceRow, "name" | "namespace" | "object">[],
  group: string,
): LastWriters {
  const found = new Map<string, Writer>()
  let unrecorded = 0
  for (const { name, namespace, object } of rows) {
    const managers = fieldManagersOf(object).filter(({ apiVersion }) =>
      apiVersion.startsWith(`${group}/`),
    )
    if (managers.length === 0) unrecorded += 1
    for (const { manager, subresource, apiVersion, time } of managers) {
      const version = apiVersion.slice(group.length + 1)
      const key = JSON.stringify([version, manager, subresource])
      const writer = found.get(key) ?? {
        version,
        manager,
        subresource,
        last: "",
        resources: [],
      }
      found.set(key, writer)
      if (after(time, writer.last)) writer.last = time
      // An object the same writer wrote with both Apply and Update counts as one.
      const previous = writer.resources[writer.resources.length - 1]
      if (previous?.name !== name || previous.namespace !== namespace)
        writer.resources.push({ namespace, name })
    }
  }
  return {
    writers: [...found.values()].sort(
      (a, b) =>
        a.version.localeCompare(b.version) ||
        (Date.parse(b.last) || 0) - (Date.parse(a.last) || 0) ||
        a.manager.localeCompare(b.manager),
    ),
    total: rows.length,
    unrecorded,
  }
}
