import { useAllocations } from "@/adapter/in/hooks/useAllocations"
import type { ListColumnContext } from "@/adapter/in/hooks/useListColumns"
import { shownColumns } from "@/domain/columns"
import { isSameKind, NODE_KIND } from "@/domain/resource"
import { CPU_COLUMN, MEMORY_COLUMN } from "@/domain/usage"

const NAMES = [CPU_COLUMN, MEMORY_COLUMN]

// CPU and Memory columns of the Node list. Total requests and usage against allocatable. Read every
// 60 seconds only while the columns are shown.
export function useNodeColumns({
  api,
  connectionId,
  kind,
  table,
  saved,
  live,
  reloads,
  brief,
}: ListColumnContext) {
  const isNode = isSameKind(kind, NODE_KIND)
  const shown =
    isNode && table !== null
      ? shownColumns(table, NAMES, saved).filter((name) => NAMES.includes(name))
      : []
  const read = useAllocations(api, connectionId, {
    wanted: shown.length > 0,
    withUsage: true,
    every: "60s",
    active: live,
    reloads,
    brief,
  })
  if (!isNode) return null
  const { error, heldNote, usageError } = read
  return {
    ...read,
    notes:
      shown.length === 0
        ? []
        : [
            ...(error
              ? [`CPU and memory of nodes could not be read: ${error}`]
              : heldNote
                ? [heldNote]
                : []),
          ],
    usageNote:
      shown.length > 0 && usageError && !error
        ? `Usage of nodes is not available: ${usageError}`
        : null,
    columns: shown,
  }
}

export type NodeColumns = NonNullable<ReturnType<typeof useNodeColumns>>
