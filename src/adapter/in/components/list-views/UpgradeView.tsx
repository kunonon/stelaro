import { dayTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { NodePodGrid } from "@/adapter/in/components/NodePodGrid"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import type {
  CordonedNode,
  UpgradeViewValue,
} from "@/adapter/in/hooks/useUpgradeView"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { errorText } from "@/domain/error-text"
import type { VersionGroup } from "@/domain/node-upgrade"
import { plural } from "@/domain/plural"
import { asOfNote } from "@/domain/read-note"

const NAMES = 5

const nodeNames = (names: string[]) =>
  names.length > NAMES
    ? `${names.slice(0, NAMES).join(", ")} and ${names.length - NAMES} more`
    : names.join(", ")

// "Upgrade" of the Node list. Shows the number of Nodes per kubelet version and the Pods remaining
// on cordoned Nodes.
export function UpgradeView(view: UpgradeViewValue) {
  const { groups, cordoned, podTable, podsNote, error, readAt, server } = view
  const count = (value: number | undefined) =>
    value ?? (podsNote ? "Can't count" : "…")
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3 text-sm">
      {error && (
        <p role="alert" className="pb-2 break-words text-destructive">
          {errorText(error)}
        </p>
      )}
      {!error && !groups && <Loading label="Reading nodes…" />}
      {groups && (
        <>
          <p className="pb-2 text-muted-foreground">
            {[
              server
                ? `API server ${server}, read when this tab connected.`
                : "The version of the API server is not known.",
              ...(readAt === null
                ? []
                : [`${asOfNote(dayTime(readAt, Date.now()))}.`]),
            ].join(" ")}
          </p>
          {view.notes.map((note) => (
            <p key={note} className="pb-2 break-words text-muted-foreground">
              {note}
            </p>
          ))}
          {groups.length === 0 ? (
            <p className="text-muted-foreground">
              {view.total > 0 ? "No nodes match the search" : "No nodes"}
            </p>
          ) : (
            <div>
              <SectionTable
                label="Kubelet versions"
                columns={[
                  {
                    name: "Kubelet",
                    cell: ({ version }: VersionGroup) => version || "Unknown",
                  },
                  {
                    name: "Nodes",
                    cell: ({ nodes }) => nodes.length,
                    sortValue: ({ nodes }) => nodes.length,
                  },
                  {
                    name: "Names",
                    wrap: "wide",
                    cell: ({ nodes }) => nodeNames(nodes),
                  },
                  {
                    name: "Version skew",
                    wrap: "wide",
                    cell: ({ skew }) =>
                      skew ? (
                        <span className="inline-flex items-start gap-1.5">
                          {skew.outside && (
                            <span className="flex h-5 items-center">
                              <StatusDot tone="failing" />
                            </span>
                          )}
                          {skew.text}
                        </span>
                      ) : (
                        "Supported"
                      ),
                  },
                ]}
                rows={groups}
                rowKey={({ version }) => version}
              />
            </div>
          )}
          {groups.length > 0 && (
            <>
              <h3 className="pt-4 pb-1 font-medium">Cordoned nodes</h3>
              {cordoned.length === 0 ? (
                <p className="text-muted-foreground">No node is cordoned.</p>
              ) : (
                <>
                  {podsNote && (
                    <p className="pb-2 break-words text-muted-foreground">
                      {podsNote}
                    </p>
                  )}
                  <div>
                    <SectionTable
                      label="Cordoned nodes"
                      columns={[
                        {
                          name: "Node",
                          cell: ({ name }: CordonedNode) => name,
                          sortValue: ({ name }) => name,
                        },
                        { name: "Ready", cell: ({ ready }) => ready },
                        {
                          name: "Kubelet",
                          cell: ({ version }) => version || "Unknown",
                          sortValue: ({ version }) => version,
                        },
                        {
                          name: "Pods left",
                          cell: ({ left }) => count(left?.length),
                          sortValue: ({ left }) => left?.length ?? null,
                        },
                        {
                          name: "DaemonSet pods",
                          cell: ({ left, daemons }) =>
                            count(left ? daemons : undefined),
                        },
                      ]}
                      rows={cordoned}
                      rowKey={({ name }) => name}
                      detail={({ name, left }) => (
                        <div className="flex flex-col items-start gap-2">
                          <JumpButton onClick={() => view.openNode(name)}>
                            {`Open node/${name}`}
                          </JumpButton>
                          {left && podTable && left.length > 0 ? (
                            <div className="w-full">
                              <NodePodGrid
                                title={`${plural(left.length, "pod")} left on ${name}`}
                                table={podTable}
                                rows={left}
                                onOpen={view.openPod}
                              />
                            </div>
                          ) : left || podsNote ? (
                            <p className="text-muted-foreground">
                              {left
                                ? "No pods other than DaemonSet and static pods."
                                : podsNote}
                            </p>
                          ) : (
                            <Loading label="Reading pods…" />
                          )}
                        </div>
                      )}
                    />
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
