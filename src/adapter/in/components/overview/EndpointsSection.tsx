import { Loading } from "@/adapter/in/components/Loading"
import { BackendsTable } from "@/adapter/in/components/overview/BackendsTable"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ServiceSections } from "@/adapter/in/hooks/useServiceEndpoints"
import { unreadNote } from "@/domain/read-note"
import type { PortLine } from "@/domain/service-endpoints"

function Title({ children }: { children: string }) {
  return (
    <h4 className="mb-1 text-xs font-medium text-muted-foreground">
      {children}
    </h4>
  )
}

// The number of endpoints per Service port and the endpoint list. Shows only EndpointSlice facts
// and does not say that traffic gets through.
export function EndpointsSection({
  ports,
  backends,
  notes,
  summary,
  problem,
  external,
  query,
  sliceError,
  podsError,
  loading,
  readAt,
  openRelated,
}: ServiceSections["endpoints"] & { openRelated: OpenRelated }) {
  const hasNodePort = ports.some(({ port }) => port.nodePort !== null)
  return (
    <OverviewSection
      id="endpoints"
      title="Endpoints"
      summary={summary}
      problem={problem}
      readAt={readAt}
      initiallyOpen
      error={
        (sliceError || podsError) && (
          <>
            {sliceError && (
              <span className="block">
                {unreadNote("EndpointSlices", sliceError)}
              </span>
            )}
            {podsError && (
              <span className="block">
                {unreadNote("pods", podsError)}. Pods that match the selector
                but are not endpoints cannot be listed.
              </span>
            )}
          </>
        )
      }
    >
      {external !== null ? (
        <p className="wrap-anywhere">External name: {external}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {ports.length > 0 && (
            <div>
              <Title>Ports</Title>
              <SectionTable
                label="Ports"
                columns={[
                  {
                    name: "Port",
                    cell: ({ port }: PortLine) => (
                      <>
                        {port.port}
                        {port.name && (
                          <span className="text-muted-foreground">
                            {" "}
                            {port.name}
                          </span>
                        )}
                      </>
                    ),
                  },
                  {
                    name: "Target port",
                    cell: ({ port, undeclared }) => (
                      <>
                        {port.targetPort}
                        {undeclared && (
                          <div className="min-w-40 text-xs whitespace-normal text-muted-foreground">
                            Port {port.targetPort} is not declared by any
                            container
                          </div>
                        )}
                      </>
                    ),
                  },
                  { name: "Protocol", cell: ({ port }) => port.protocol },
                  ...(hasNodePort
                    ? [
                        {
                          name: "Node port",
                          cell: ({ port }: PortLine) => port.nodePort ?? "—",
                        },
                      ]
                    : []),
                  {
                    name: "Ready",
                    cell: ({ ready }) => (loading ? "…" : ready),
                  },
                ]}
                rows={ports}
                rowKey={({ key }) => key}
              />
            </div>
          )}
          <div>
            <Title>Backends</Title>
            {query && (
              <p className="mb-1 wrap-anywhere text-muted-foreground">
                Selector: {query}
              </p>
            )}
            {loading ? (
              <Loading label="Reading endpoints…" />
            ) : (
              <>
                {notes.map((note) => (
                  <p key={note} className="mb-1 text-muted-foreground">
                    {note}
                  </p>
                ))}
                {backends.length > 0 && (
                  <BackendsTable lines={backends} openRelated={openRelated} />
                )}
              </>
            )}
          </div>
        </div>
      )}
    </OverviewSection>
  )
}
