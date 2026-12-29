import { useMemo, useState } from "react"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  CRD_GROUP,
  crdListKind,
  crdVersionsOf,
  lastWriters,
} from "@/domain/crd-versions"
import { uidOf } from "@/domain/overview"
import { LIST_LIMIT } from "@/domain/resource"

const WRITE_FIELDS: readonly string[] = [
  "metadata/managedFields/manager",
  "metadata/managedFields/apiVersion",
  "metadata/managedFields/time",
  "metadata/managedFields/subresource",
]

// The CRD version table and "Find writers". The resource list is read once across all namespaces,
// only when pressed.
// null for anything but a CRD.
export function useCrdVersions({
  api,
  connectionId,
  target,
  object,
  live,
  reconnects,
  isOpen,
  brief,
}: DetailContext) {
  const isCrd =
    target.kind.group === CRD_GROUP &&
    target.kind.kind === "CustomResourceDefinition" &&
    object !== null
  const versions = useMemo(
    () => (isCrd ? crdVersionsOf(object) : []),
    [isCrd, object],
  )
  const listKind = isCrd ? crdListKind(object) : null
  // Not read until pressed. After pressing, the pane's Refresh also re-reads.
  const [pressed, setPressed] = useState(false)
  const read = useRead(
    listKind
      ? () => api.readObjects(connectionId, listKind, { fields: WRITE_FIELDS })
      : null,
    {
      key: `${connectionId}/${uidOf(object)}`,
      every: "press",
      active: live && isOpen("crd-versions", true),
      reloads: reconnects,
    },
  )
  const table = read.value?.table ?? null
  const group = listKind?.group ?? ""
  const writers = useMemo(
    () => (table ? lastWriters(table.rows, group) : null),
    [table, group],
  )
  if (!isCrd || versions.length === 0) return null
  return {
    versions,
    kind: listKind,
    writers: writers && {
      ...writers,
      // Do not show the count of a list cut off at the limit as if it were the full count
      cut: table?.truncated ? LIST_LIMIT : null,
    },
    readAt: read.readAt,
    loading: read.loading,
    error: brief(read.error),
    find: () => {
      setPressed(true)
      read.refresh()
    },
    refresh: pressed ? read.refresh : undefined,
  }
}
