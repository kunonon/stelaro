import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { NodeComparisonValue } from "@/adapter/in/hooks/useNodeComparison"
import { Button } from "@/adapter/in/ui/button"
import { cappedNote } from "@/domain/read-note"

// Pods not yet placed and the mismatched conditions per Node. Read only when pressed.
export function NodeComparisonSection({
  nodes,
  gated,
  notEvaluated,
  truncated,
  heldNote,
  error,
  reading,
  readAt,
  compare,
  openRelated,
}: NodeComparisonValue & { openRelated: OpenRelated }) {
  return (
    <OverviewSection
      id="compareNodes"
      title="Compare with nodes"
      initiallyOpen
      readAt={readAt}
      error={error && `Could not read nodes: ${error}`}
    >
      {gated && <p className="mb-1.5 wrap-anywhere">{gated}</p>}
      {/* Stays after the press (focus is not lost) */}
      <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          variant="outline"
          size="xs"
          aria-busy={reading}
          onClick={compare}
        >
          {nodes ? "Compare again" : "Compare"}
        </Button>
        {!nodes && !reading && !error && (
          <span className="text-muted-foreground">
            Reads all nodes and pods in the cluster once.
          </span>
        )}
        {reading && !nodes && <Loading label="Reading nodes and pods…" />}
      </div>
      {nodes && (
        <>
          {heldNote && (
            <p className="mb-1.5 wrap-anywhere text-muted-foreground">
              {heldNote}
            </p>
          )}
          {truncated && (
            <p className="mb-1.5 text-muted-foreground">
              {cappedNote("nodes")}
            </p>
          )}
          {nodes.length === 0 ? (
            <p className="text-muted-foreground">No nodes</p>
          ) : (
            <SectionTable
              label="Compare with nodes"
              columns={[
                {
                  name: "Node",
                  cell: ({ name }) => (
                    <RelatedLink
                      target={{
                        group: "",
                        kind: "Node",
                        namespace: null,
                        name,
                      }}
                      openRelated={openRelated}
                    >
                      {name}
                    </RelatedLink>
                  ),
                },
                {
                  name: "Unmet conditions",
                  wrap: "wide",
                  cell: ({ unmet, unknown }) => (
                    <ul>
                      {unmet.map((text) => (
                        <li key={text}>{text}</li>
                      ))}
                      {unmet.length === 0 && unknown.length === 0 && (
                        <li>No unmet condition found</li>
                      )}
                      {unknown.map((text) => (
                        <li key={text} className="text-muted-foreground">
                          {text}
                        </li>
                      ))}
                    </ul>
                  ),
                },
              ]}
              rows={nodes}
              rowKey={({ name }) => name}
            />
          )}
          <p className="mt-1.5 text-muted-foreground">
            {notEvaluated.length > 0 &&
              `Not evaluated: ${notEvaluated.join(", ")}. `}
            Preemption and other scheduler conditions are not checked. A node
            without unmet conditions may still not accept this pod.
          </p>
        </>
      )}
    </OverviewSection>
  )
}
