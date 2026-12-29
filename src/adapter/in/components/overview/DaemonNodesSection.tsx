import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { DaemonNodesValue } from "@/adapter/in/hooks/useDaemonNodes"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import { DAEMON_STATE, daemonSummary } from "@/domain/daemon-nodes"
import { cappedNote } from "@/domain/read-note"

// The per-Node Pod status of a DaemonSet and why Nodes are excluded.
// Exclusion is often intentional configuration, so it is not colored as abnormal.
export function DaemonNodesSection({
  nodes,
  podsUnread,
  truncatedPods,
  truncated,
  readAt,
  error,
  podsError,
  openRelated,
}: DaemonNodesValue & {
  // Why the owned Pods could not be read
  podsError: string
  openRelated: OpenRelated
}) {
  return (
    <OverviewSection
      id="daemonNodes"
      title="Nodes"
      readAt={readAt}
      error={error && `Could not read nodes: ${error}`}
    >
      {!nodes && !error && <Loading label="Reading nodes…" />}
      {nodes && (
        <>
          <p className="mb-1.5">{daemonSummary(nodes) || "No nodes"}</p>
          {!podsUnread && podsError && (
            <p className="mb-1.5 wrap-anywhere text-muted-foreground">
              Could not refresh pods: {podsError}
            </p>
          )}
          {(truncatedPods || (podsUnread && podsError)) && (
            <p className="mb-1.5 wrap-anywhere text-muted-foreground">
              {podsUnread
                ? `Pods could not be read, so it is unknown which nodes have no pod: ${podsError}`
                : cappedNote("pods")}
            </p>
          )}
          {podsUnread && !podsError && <Loading label="Reading pods…" />}
          {truncated && (
            <p className="mb-1.5 text-muted-foreground">
              {cappedNote("nodes")}
            </p>
          )}
          {nodes.length > 0 && (
            <SectionTable
              label="Nodes"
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
                  sortValue: ({ name }) => name,
                },
                {
                  name: "State",
                  cell: ({ state }) => DAEMON_STATE[state],
                  sortValue: ({ state }) => DAEMON_STATE[state],
                },
                {
                  name: "Pod",
                  cell: ({ pod }) =>
                    pod && (
                      <RelatedLink
                        target={{
                          group: "",
                          kind: "Pod",
                          namespace: pod.row.namespace,
                          name: pod.row.name,
                        }}
                        openRelated={openRelated}
                      >
                        {pod.row.name}
                      </RelatedLink>
                    ),
                },
                {
                  name: "Reason",
                  wrap: "wide",
                  cell: ({ reasons }) => (
                    <ul>
                      {reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  ),
                },
              ]}
              rows={nodes}
              rowKey={({ name }) => name}
            />
          )}
        </>
      )}
    </OverviewSection>
  )
}
