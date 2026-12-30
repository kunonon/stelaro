import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import type { Controller } from "@/domain/owners"
import type { Listed } from "@/domain/read-note"
import type { Check } from "@/domain/references"
import {
  kindKey,
  type ResourceKind,
  type ResourceRef,
  type ResourceTable,
  resourceRefOf,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// table is used to show rows as they are (with columns such as Status). Absent if unreadable.
export type ListRead = Listed & { table?: ResourceTable }

export interface ObjectReader {
  // Distinguishes absent (404) from unreadable. Returns the reason as the API server's text.
  one: (target: ResourceRef, fields: readonly string[]) => Promise<Check>
  many: (
    kind: ResourceKind,
    options: {
      namespace?: string
      labelSelector?: string
      fieldSelector?: string
      fields: readonly string[]
    },
  ) => Promise<ListRead>
}

// The single and list reads used by sections. Failures are returned as values rather than
// rejections, and those rejected for lack of permission are remembered and not resent.
export function objectReader({
  api,
  connectionId,
  refusals,
  reconnects,
}: Pick<DetailContext, "connectionId" | "refusals" | "reconnects"> & {
  api: Pick<ClusterApi, "readObject" | "readObjects">
}): ObjectReader {
  const send = heldRefusals(refusals, reconnects)
  return {
    one: async (target, fields) => {
      const outcome = await send(
        `get ${kindKey(target.kind)} ${target.namespace} ${target.name}`,
        () => api.readObject(connectionId, target, fields),
      )
      if (outcome.kind === "read")
        return { state: "found", object: outcome.object }
      return outcome.code === 404
        ? { state: "missing" }
        : { state: "unknown", reason: outcome.error }
    },
    many: async (kind, options) => {
      const outcome = await send(listOf(kind, options.namespace ?? "*"), () =>
        api.readObjects(connectionId, kind, options),
      )
      return outcome.kind === "read"
        ? {
            items: outcome.table.rows.map(({ object }) => object),
            error: "",
            truncated: outcome.table.truncated,
            table: outcome.table,
          }
        : { items: null, error: outcome.error, truncated: false }
    },
  }
}

// checking before reading finishes, unchecked while not reading. The reason is shortened if it is
// already shown on the connection row.
export function shownCheck(
  check: Check | undefined,
  loading: boolean,
  brief: (reason: string) => string,
): Check {
  if (!check) return { state: loading ? "checking" : "unchecked" }
  return check.state === "unknown"
    ? { ...check, reason: brief(check.reason) }
    : check
}

// Reads one owner. If the kind cannot be looked up, returns why it could not be checked.
export async function readOwner(
  { kinds, kindList }: Pick<DetailContext, "kinds" | "kindList">,
  reader: ObjectReader,
  owner: Controller,
  namespace: string,
  fields: readonly string[],
): Promise<Check> {
  const ref = resourceRefOf(kinds, { ...owner, namespace })
  if (ref) return reader.one(ref, fields)
  const { error } = listedKind(kinds, kindList, owner)
  return {
    state: "unknown",
    reason: error || "the kinds of the cluster are still being read",
  }
}

// Looks up from the cluster's kind list and reads the list. A kind not included yields 0; a kind
// that cannot be looked up becomes a reason.
export async function readListed(
  { kinds, kindList }: Pick<DetailContext, "kinds" | "kindList">,
  reader: ObjectReader,
  wanted: { group: string; kind: string },
  options: Parameters<ObjectReader["many"]>[1],
): Promise<ListRead> {
  const { kind, absent, error } = listedKind(kinds, kindList, wanted)
  if (kind) return reader.many(kind, options)
  return absent
    ? { items: [], error: "", truncated: false }
    : { items: null, error, truncated: false }
}
