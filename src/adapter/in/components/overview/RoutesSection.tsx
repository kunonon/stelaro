import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { RoutesSectionValue } from "@/adapter/in/hooks/useIngressRoutes"
import { Button } from "@/adapter/in/ui/button"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { SERVICE_KIND } from "@/domain/resource"

type Row = RoutesSectionValue["rows"][number]

// The backend of each Ingress path. Backend problems are shown on that path's row.
export function RoutesSection({
  rows,
  problem,
  note,
  readAt,
  trace,
  test,
  openRelated,
}: Omit<RoutesSectionValue, "refresh"> & { openRelated: OpenRelated }) {
  const reasons = [
    ...new Set(rows.flatMap(({ status }) => status?.reason ?? [])),
  ]
  return (
    <OverviewSection
      id="routes"
      title="Routes"
      summary={String(rows.length)}
      problem={problem}
      readAt={readAt}
      initiallyOpen
    >
      <SectionTable
        label="Routes"
        columns={[
          {
            name: "Host",
            cell: ({ kind, host }: Row) =>
              kind === "default" ? "Default backend" : host,
          },
          {
            name: "Path",
            wrap: "narrow",
            // Keeps a short path from breaking mid-way when squeezed by the adjacent non-wrapping
            // column
            cell: ({ kind, path }) => (
              <div className="min-w-24">
                {kind === "default" ? "—" : path || "All paths"}
              </div>
            ),
          },
          { name: "Path type", cell: ({ pathType }) => pathType || "—" },
          {
            name: "Backend",
            wrap: "wide",
            cell: ({ backend, namespace }) =>
              backend === null ? (
                "—"
              ) : backend.service === "" ? (
                backend.resource
              ) : (
                <>
                  <RelatedLink
                    target={{
                      group: SERVICE_KIND.group,
                      kind: SERVICE_KIND.kind,
                      namespace,
                      name: backend.service,
                    }}
                    openRelated={openRelated}
                  >
                    {backend.service}
                  </RelatedLink>
                  {backend.port !== null && `:${backend.port}`}
                </>
              ),
          },
          {
            name: "Ready endpoints",
            cell: ({ status }) =>
              status === null ? (
                "—"
              ) : status.problem ? (
                <span className="inline-flex items-center gap-1.5 text-destructive">
                  <StatusDot tone="failing" />
                  {status.text}
                </span>
              ) : (
                status.text
              ),
          },
          // A URL cannot be built from a row whose host cannot be narrowed to one
          ...(rows.some(({ target }) => target)
            ? [
                {
                  name: "Trace",
                  cell: ({ target, host }: Row) =>
                    target ? (
                      <Button
                        variant="outline"
                        size="xs"
                        aria-label={`Trace ${host}${target.path}`}
                        onClick={() => trace(target)}
                      >
                        Trace…
                      </Button>
                    ) : (
                      "—"
                    ),
                },
                {
                  name: "Test",
                  cell: (row: Row) =>
                    row.target ? (
                      <Button
                        variant="outline"
                        size="xs"
                        aria-label={`Test ${row.host}${row.target.path}`}
                        onClick={() => test(row)}
                      >
                        Test…
                      </Button>
                    ) : (
                      "—"
                    ),
                },
              ]
            : []),
        ]}
        rows={rows}
        rowKey={({ key }) => key}
      />
      {/* Rows with the same reason repeat, so the reason appears once below the table */}
      {reasons.map((reason) => (
        <p key={reason} className="mt-1.5 break-words text-muted-foreground">
          Cannot be determined: {reason}
        </p>
      ))}
      {note && <p className="mt-1.5 text-muted-foreground">{note}</p>}
    </OverviewSection>
  )
}
