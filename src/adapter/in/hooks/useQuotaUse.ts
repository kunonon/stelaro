import { useMemo } from "react"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import type { ListColumnContext } from "@/adapter/in/hooks/useListColumns"
import { isSameKind } from "@/domain/resource"
import {
  isQuotaCounted,
  quotaItems,
  quotaScopeText,
  RESOURCE_QUOTA_KIND,
} from "@/domain/resource-quota"

// Used and remaining per ResourceQuota item. Decided only from the object; sends no requests.
export function useQuotaUse({ object, target: { kind } }: DetailContext) {
  return useMemo(
    () =>
      isSameKind(kind, RESOURCE_QUOTA_KIND) && object
        ? {
            items: quotaItems(object),
            scope: quotaScopeText(object),
            counted: isQuotaCounted(object),
            refresh: undefined,
          }
        : null,
    [object, kind],
  )
}

export type QuotaUseValue = NonNullable<ReturnType<typeof useQuotaUse>>

// The Used column of the ResourceQuota list. Built from the status carried on the row; sends no
// requests.
export function useQuotaColumns({ kind, table }: ListColumnContext) {
  return isSameKind(kind, RESOURCE_QUOTA_KIND)
    ? {
        rows: table?.rows ?? [],
        notes: [],
        usageNote: null,
        columns: undefined,
        refresh: () => {},
      }
    : null
}

export type QuotaColumns = NonNullable<ReturnType<typeof useQuotaColumns>>
