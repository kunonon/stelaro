import { useMemo } from "react"
import { LimitedList } from "@/adapter/in/components/map/LimitedList"
import { ResultRow } from "@/adapter/in/components/map/ResultRow"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import type { ClusterMapData, ClusterMapModel } from "@/domain/cluster-map"
import { gapsOf } from "@/domain/map-changes"
import type { MapTarget } from "@/domain/map-locate"
import {
  impactGaps,
  mapNodes,
  type NodeLoss,
  nodeImpact,
} from "@/domain/map-node-impact"
import { plural } from "@/domain/plural"

// Number listed at once
const MAX_LISTED = 40

// Workloads that lose ready Pods when a Node goes down, shown in the map's right panel
export function NodeImpactResult({
  data,
  model,
  node,
  nodeCount,
  onNodeChange,
  onShow,
}: {
  data: ClusterMapData
  model: ClusterMapModel
  // The selected Node. Empty if none is selected yet.
  node: string
  // Number of Nodes in the cluster. null if not read.
  nodeCount: number | null
  onNodeChange: (node: string) => void
  onShow: (target: MapTarget) => void
}) {
  const nodes = useMemo(() => mapNodes(model), [model])
  const impact = useMemo(
    () => (node ? nodeImpact(model, node, nodeCount) : null),
    [model, node, nodeCount],
  )
  const gaps = gapsOf(data)
  const group = (title: string, losses: NodeLoss[]) =>
    losses.length > 0 && (
      <section className="flex flex-col gap-1 border-t px-3 py-2">
        <h4 className="text-xs font-medium text-muted-foreground">
          {title} ({losses.length})
        </h4>
        <LimitedList
          items={losses}
          limit={MAX_LISTED}
          className="flex flex-col gap-1.5"
          noun="workload"
          of={title}
          render={({ workload, lost, ready, concentrated, services }) => (
            <ResultRow
              key={workload.key}
              kind={workload.kind}
              namespace={workload.namespace}
              name={workload.name}
              onShow={() =>
                onShow({
                  group: workload.group,
                  kind: workload.kind,
                  namespace: workload.namespace,
                  name: workload.name,
                  uid: workload.kind === "Pod" ? workload.pods[0].uid : "",
                })
              }
            >
              <p>
                {concentrated
                  ? `All ${ready} ready Pods on one Node`
                  : `Loses ${lost} of ${plural(ready, "ready Pod")}`}
              </p>
              {services.map(({ name, hosts }) => (
                <p key={name}>
                  Service {name} has no other ready Pod
                  {hosts.length > 0 && ` (hosts: ${hosts.join(", ")})`}
                </p>
              ))}
            </ResultRow>
          )}
        />
      </section>
    )
  return (
    <div className="flex flex-col text-sm">
      <div className="flex flex-col gap-2 px-3 py-2">
        {model.scope !== null && (
          <p className="text-xs">
            Only workloads in {model.scope} are checked.
          </p>
        )}
        <NativeSelect
          size="sm"
          aria-label="Node"
          className="w-full"
          value={node}
          onChange={(event) => onNodeChange(event.target.value)}
        >
          <NativeSelectOption value="">Choose a Node</NativeSelectOption>
          {/* All Pods of the Node can disappear after it is selected */}
          {[
            ...nodes,
            ...(node === "" || nodes.includes(node) ? [] : [node]),
          ].map((name) => (
            <NativeSelectOption key={name} value={name}>
              {name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <p className="text-xs text-muted-foreground">
          Nodes without Pods on this map are not listed.
        </p>
      </div>
      {impact &&
        (gaps.includes("Pod") ? (
          <p className="border-t px-3 py-2">
            The impact can't be determined: not all Pods could be read.
          </p>
        ) : (
          <>
            <ul className="flex flex-col gap-1 border-t px-3 py-2 text-xs text-muted-foreground">
              {impactGaps(gaps).map((gap) => (
                <li key={gap}>{gap}</li>
              ))}
              <li>
                Whether these Pods can start on another Node is not checked.
              </li>
              <li>DaemonSets and static Pods are not counted.</li>
            </ul>
            {group("Lose all ready Pods", impact.all)}
            {group("Lose some ready Pods", impact.some)}
            {impact.all.length + impact.some.length === 0 && (
              <p className="border-t px-3 py-2">
                No workload has a ready Pod on {node}
              </p>
            )}
          </>
        ))}
    </div>
  )
}
