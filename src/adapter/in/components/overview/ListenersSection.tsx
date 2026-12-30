import { CrossNamespaceRefs } from "@/adapter/in/components/overview/CrossNamespaceRefs"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ListenersValue } from "@/adapter/in/hooks/useGatewayStatus"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { conditionOf } from "@/domain/gateway-api"

type Row = ListenersValue["rows"][number]

function State({ problem, conditions }: Row) {
  if (problem)
    return (
      <span className="inline-flex items-center gap-1.5 text-destructive">
        <StatusDot tone="failing" />
        Not ready
      </span>
    )
  for (const type of ["Programmed", "Accepted"]) {
    const found = conditionOf(conditions, type)
    if (found) return found.status === "True" ? type : `${type} unknown`
  }
  return "—"
}

// Per listener of a Gateway or ListenerSet, the number of attached routes and the status
export function ListenersSection({
  rows,
  problem,
  note,
  refs,
  openRelated,
}: ListenersValue & { openRelated: OpenRelated }) {
  return (
    <OverviewSection
      id="listeners"
      title="Listeners"
      summary={String(rows.length)}
      problem={problem}
      initiallyOpen
    >
      <SectionTable
        label="Listeners"
        columns={[
          { name: "Listener", cell: ({ name }: Row) => name },
          {
            name: "Port",
            cell: ({ port, protocol }) => `${port ?? "—"} ${protocol}`,
          },
          {
            name: "Host name",
            cell: ({ hostname }) => hostname || "Any",
          },
          {
            name: "Attached routes",
            cell: ({ attached }) => attached ?? "—",
          },
          { name: "Status", cell: (row) => <State {...row} /> },
          {
            name: "Reason",
            wrap: "wide",
            cell: ({ reasons }) =>
              reasons.length === 0
                ? "—"
                : reasons.map((reason) => <p key={reason}>{reason}</p>),
          },
        ]}
        rows={rows}
        rowKey={({ name }) => name}
      />
      {note && <p className="mt-1.5 text-muted-foreground">{note}</p>}
      <CrossNamespaceRefs refs={refs} openRelated={openRelated} />
    </OverviewSection>
  )
}
