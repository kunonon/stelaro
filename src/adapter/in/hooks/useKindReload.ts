import { useEffect, useRef } from "react"
import type { useApiResources } from "@/adapter/in/hooks/useApiResources"
import { CRD_GROUP } from "@/domain/crd-versions"
import { record, text } from "@/domain/json"
import { pinKey } from "@/domain/pinned-kinds"
import type { ResourceKind } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// Number of checks and interval for waiting until a created CRD appears as an API.
export const CRD_CHECKS = 5
export const CRD_CHECK_MS = 1_000

const CRD_KIND: ResourceKind = {
  group: CRD_GROUP,
  version: "v1",
  plural: "customresourcedefinitions",
  kind: "CustomResourceDefinition",
  namespaced: false,
  label: "CustomResourceDefinitions",
}

const established = (object: unknown) => {
  const { conditions } = record(record(object).status)
  return (
    Array.isArray(conditions) &&
    conditions.some((condition) => {
      const { type, status } = record(condition)
      return type === "Established" && status === "True"
    })
  )
}

// Name of the created CRD and the kind it adds. null if it is not a CRD.
export function createdCrd(
  object: unknown,
): { name: string; group: string; kind: string } | null {
  const { apiVersion, kind, metadata, spec } = record(object)
  const { name } = record(metadata)
  if (
    kind !== CRD_KIND.kind ||
    !String(apiVersion).startsWith(`${CRD_GROUP}/`) ||
    typeof name !== "string"
  )
    return null
  const { group, names } = record(spec)
  return { name, group: text(group), kind: text(record(names).kind) }
}

// Waits only briefly for the created CRD to become Established. If it cannot be read, waiting would
// tell nothing, so it stops there.
export async function waitForCrd(
  api: Pick<ClusterApi, "readObject">,
  connectionId: string,
  name: string,
  isAlive: () => boolean,
): Promise<void> {
  for (let check = 0; check < CRD_CHECKS && isAlive(); check++) {
    await new Promise((resolve) => setTimeout(resolve, CRD_CHECK_MS))
    const read = await api
      .readObject(connectionId, { kind: CRD_KIND, namespace: null, name }, [
        "status/conditions",
      ])
      .catch(() => null)
    if (read?.kind !== "read" || established(read.object)) return
  }
}

// Triggers for re-reading the cluster's kinds. There is no periodic re-read (it would fill the
// Operation Log).
// - Finished typing an unknown kind in kind=: re-reads only once per word.
// - Created a CRD in this app: waits briefly for it to become Established, then re-reads.
export function useKindReload(
  api: Pick<ClusterApi, "readObject">,
  connectionId: string,
  discovery: Pick<
    ReturnType<typeof useApiResources>,
    "kinds" | "failed" | "loading" | "retry"
  >,
  unknownKind: string | null,
) {
  const tried = useRef(new Set<string>())
  // Does not overlap while nothing has been read yet or a read is in progress (so as not to cut off
  // the spaced re-reads right after connecting).
  const ready = discovery.kinds !== null && !discovery.loading
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when an unknown word appears and when reading finishes
  useEffect(() => {
    const word = unknownKind?.toLowerCase()
    if (word === undefined || !ready || tried.current.has(word)) return
    tried.current.add(word)
    discovery.retry()
  }, [unknownKind, ready])

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  return {
    // Receives a created resource. Does nothing if it is not a CRD.
    created: async (object: unknown) => {
      const crd = createdCrd(object)
      if (!crd) return
      await waitForCrd(api, connectionId, crd.name, () => alive.current)
      if (alive.current) discovery.retry()
    },
    // Whether the kind being viewed disappeared from the list that was read. If its group could not
    // be read, does not say it disappeared.
    gone: (viewing: ResourceKind, kinds: readonly ResourceKind[]) =>
      ready &&
      !kinds.some((kind) => pinKey(kind) === pinKey(viewing)) &&
      !discovery.failed.some(({ groupVersion }) =>
        groupVersion.startsWith(`${viewing.group}/`),
      ),
  }
}
