import { useMemo } from "react"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { readUsers } from "@/adapter/in/hooks/read-users"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { useRead } from "@/adapter/in/hooks/useRead"
import { cappedNote } from "@/domain/read-note"
import {
  classifyData,
  type DataItem,
  type DataUse,
} from "@/domain/reference-index"
import { checkedNote, uncheckedNotes } from "@/domain/reference-users"
import { REFERENCE_KINDS, TEMPLATE_KINDS } from "@/domain/references"
import { isSameKind, resourceRefOf } from "@/domain/resource"
import { listFieldsOf } from "@/domain/row-fields"

const ORDER: readonly DataUse[] = ["none", "revisions", "managed", "used"]

// The "Unused check" view of the ConfigMap and Secret lists. On selection and on Refresh, reads the
// referrers of one namespace once.
// Its own list reads only metadata and the Type column, so Secret values never arrive.
export function useUnusedView({
  api,
  connectionId,
  kind,
  kinds,
  namespace,
  filter,
  live,
  reconnects,
  isShown,
  openDetail,
  brief,
}: ListViewContext) {
  const dataKind = (["ConfigMap", "Secret"] as const).find((name) =>
    isSameKind(kind, REFERENCE_KINDS[name]),
  )
  const read = useRead(
    dataKind && namespace !== null && isShown("unused")
      ? async () => {
          // Read the list first, so that objects added later do not look like they existed before
          // the references were read.
          const items = await api.readObjects(connectionId, kind, {
            namespace,
            fields: [
              "metadata/name",
              "metadata/ownerReferences",
              ...listFieldsOf(kind),
            ],
          })
          if (items.kind === "refused") return items
          return {
            kind: "read" as const,
            table: items.table,
            ...(await readUsers(api, sendAlways, connectionId, namespace, {
              secret: dataKind === "Secret",
              revisions: true,
            })),
          }
        }
      : null,
    {
      key: `${connectionId}/${dataKind}/${namespace}`,
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  const { value } = read
  const items = useMemo(() => {
    if (!value || !dataKind) return null
    const type = value.table.columns.indexOf("Type")
    return new Map(
      classifyData(
        dataKind,
        value.table.rows.map(({ name, cells, object }) => ({
          name,
          type: cells[type] ?? "",
          object,
        })),
        value.lists,
        value.revisions,
      ).map((item) => [item.name, item]),
    )
  }, [value, dataKind])
  const groups = useMemo(
    () =>
      value && items
        ? ORDER.map((use) => ({
            use,
            items: filter(value.table).rows.flatMap(({ name }): DataItem[] => {
              const item = items.get(name)
              return item?.use === use ? [item] : []
            }),
          }))
        : null,
    [value, items, filter],
  )

  if (!dataKind) return null
  const openRelated: OpenRelated = (related) => {
    const target = resourceRefOf(kinds, related)
    return target && (() => openDetail(target))
  }
  const failed = (value?.failed ?? []).map((entry) => ({
    ...entry,
    reason: brief(entry.reason),
  }))
  const capped = value?.capped ?? []
  const details = [
    ...new Set(failed.flatMap(({ detail }) => (detail ? [brief(detail)] : []))),
  ]
  return {
    label: "Unused check",
    disabled:
      namespace === null ? "Narrow the list to one namespace first" : null,
    refresh: read.refresh,
    readAt: read.readAt,
    loading: read.loading,
    error: brief(read.error),
    kind: dataKind,
    namespace: namespace ?? "",
    groups,
    // The count before filtering by the search condition.
    total: value?.table.rows.length ?? 0,
    // Whether any kind could not be read or was cut off at the limit.
    partial: failed.length > 0 || capped.length > 0,
    notes: value
      ? [
          ...(value.table.truncated ? [cappedNote(kind.label)] : []),
          ...capped.map((what) => cappedNote(what)),
          checkedNote(
            value.checked,
            TEMPLATE_KINDS.map(({ label }) => label),
          ),
          ...uncheckedNotes({ kind: dataKind, name: "" }, failed, true),
          ...details,
        ].filter((note) => note !== "")
      : [],
    openRelated,
  }
}

export type UnusedSection = NonNullable<ReturnType<typeof useUnusedView>>
