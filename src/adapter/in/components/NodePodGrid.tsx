import { OpenLink } from "@/adapter/in/components/OpenLink"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import type { NodePodRow } from "@/adapter/in/hooks/useDrainWork"
import { cellText, sortValue } from "@/domain/columns"
import type { ResourceRow, ResourceTable } from "@/domain/resource"

// Pods remaining when draining a Node. Shows only which Pods and the facts read (drain check, and
// the Upgrade view of the list). Fact sentences are long and contain PodDisruptionBudget and Node
// names, so wrap and show them in full.
export function NodePodGrid({
  title,
  table,
  rows,
  onOpen,
}: {
  title: string
  table: ResourceTable
  rows: readonly NodePodRow[]
  onOpen: (row: ResourceRow) => void
}) {
  const plain = (name: string): SectionColumn<NodePodRow> => ({
    name,
    cell: ({ row }) => cellText(table, row, name),
    sortValue: ({ row }) => sortValue(cellText(table, row, name)),
  })
  const columns: SectionColumn<NodePodRow>[] = [
    {
      name: "Name",
      wrap: "narrow",
      cell: ({ row }) => (
        <div className="min-w-32">
          <OpenLink label={`Open Pod/${row.name}`} open={() => onOpen(row)}>
            {row.name}
          </OpenLink>
          <div className="text-muted-foreground">{row.namespace}</div>
        </div>
      ),
      sortValue: ({ row }) => row.name,
    },
    plain("Status"),
    plain("Age"),
    {
      name: "Details",
      wrap: "wide",
      cell: ({ facts }) =>
        facts.length > 0
          ? facts.map((fact) => <div key={fact}>{fact}</div>)
          : "—",
    },
  ]
  return (
    <SectionTable
      label={title}
      columns={columns}
      rows={rows}
      rowKey={({ row }) => row.key}
      onRowClick={({ row }) => onOpen(row)}
    />
  )
}
