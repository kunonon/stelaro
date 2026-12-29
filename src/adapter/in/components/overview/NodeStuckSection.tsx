import type { ReactNode } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { NodeStuck } from "@/adapter/in/hooks/useNodeStuck"
import type { StuckLine } from "@/domain/node-stuck"
import { plural } from "@/domain/plural"

const Lines = ({ lines }: { lines: string[] }) =>
  lines.map((line) => <div key={line}>{line}</div>)

// Pods and volumes remaining on an unresponsive Node, and adding or removing the taint that reports
// it is down
export function NodeStuckSection({
  ready,
  marked,
  lines,
  partial,
  others,
  loading,
  notes,
  readAt,
  actions,
  openRelated,
}: NodeStuck & {
  // The button that adds or removes the taint
  actions?: ReactNode
  openRelated: OpenRelated
}) {
  const left = lines?.filter(({ left }) => left).length ?? 0
  return (
    <OverviewSection
      id="stuck"
      title="Stuck on this node"
      initiallyOpen
      problem={left > 0 ? `${left} not cleaned up` : undefined}
      readAt={readAt}
    >
      <div className="flex flex-col gap-1.5">
        {marked && (
          <p>
            {ready === "Ready"
              ? "This node is Ready again, but it still has the out-of-service taint. New pods that don't tolerate it are not placed here until you remove it."
              : "This node is marked as out of service. Remove the taint after the node is back."}
          </p>
        )}
        {notes.map((note) => (
          <p key={note} className="wrap-anywhere text-muted-foreground">
            {note}
          </p>
        ))}
        {!lines && loading && <Loading label="Reading pods and volumes…" />}
        {lines?.length === 0 && !partial && (
          <p className="text-muted-foreground">
            No pod is waiting to be deleted here.
          </p>
        )}
        {lines && lines.length > 0 && (
          <div>
            <SectionTable
              label="Stuck on this node"
              columns={[
                {
                  name: "Pod",
                  wrap: "narrow",
                  cell: ({ pod }: StuckLine) =>
                    pod ? (
                      <div className="min-w-32">
                        <RelatedLink
                          target={{ group: "", kind: "Pod", ...pod }}
                          openRelated={openRelated}
                        >
                          {pod.name}
                        </RelatedLink>
                        <div className="text-muted-foreground">
                          {pod.namespace}
                        </div>
                      </div>
                    ) : (
                      "—"
                    ),
                },
                {
                  name: "State",
                  wrap: "wide",
                  cell: ({ facts }) => <Lines lines={facts} />,
                },
                {
                  name: "Volumes",
                  wrap: "wide",
                  cell: ({ volumes }) =>
                    volumes.length > 0 ? <Lines lines={volumes} /> : "—",
                },
              ]}
              rows={lines}
              rowKey={({ key }) => key}
            />
          </div>
        )}
        {others > 0 && ready !== "Ready" && (
          <p className="text-muted-foreground">
            {`${plural(others, "other pod")} on this node ${others === 1 ? "is" : "are"} not being deleted.`}
          </p>
        )}
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </OverviewSection>
  )
}
