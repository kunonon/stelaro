import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import type { Health } from "@/domain/cluster-map"
import type { BackendLine, EndpointState } from "@/domain/service-endpoints"

const TONES: Record<EndpointState, Health> = {
  Ready: "ok",
  "Not ready": "progressing",
  "No matching port": "failing",
  Terminating: "idle",
  "Terminating, still serving": "idle",
  "Not an endpoint": "progressing",
  Unknown: "idle",
}

// The table of a Service's endpoints and the Pods matching its selector
export function BackendsTable({
  lines,
  openRelated,
}: {
  lines: BackendLine[]
  openRelated: OpenRelated
}) {
  return (
    <SectionTable
      label="Backends"
      columns={[
        {
          name: "Pod",
          wrap: "wide",
          cell: ({ target }: BackendLine) =>
            target ? (
              <RelatedLink target={target} openRelated={openRelated}>
                {target.name}
              </RelatedLink>
            ) : (
              <span className="text-muted-foreground">Not a pod</span>
            ),
        },
        {
          name: "Pod status",
          cell: ({ podStatus }) => podStatus || "—",
        },
        {
          name: "Endpoint",
          cell: ({ state }) => (
            <span className="inline-flex items-center gap-1.5">
              <StatusDot tone={TONES[state]} />
              {state}
            </span>
          ),
        },
        {
          name: "Address",
          cell: ({ addresses }) =>
            addresses.length === 0
              ? "—"
              : addresses.map((address) => <div key={address}>{address}</div>),
        },
        {
          name: "Reason",
          wrap: "wide",
          cell: ({ reasons }) =>
            reasons.map((reason) => <div key={reason}>{reason}</div>),
        },
      ]}
      rows={lines}
      rowKey={({ key }) => key}
    />
  )
}
