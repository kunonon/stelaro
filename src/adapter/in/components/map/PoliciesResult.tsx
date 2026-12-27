import { useMemo } from "react"
import { LimitedList } from "@/adapter/in/components/map/LimitedList"
import { MapLink, type OpenResource } from "@/adapter/in/components/map/MapLink"
import { PanelButton } from "@/adapter/in/components/map/PanelButton"
import { WarningIcon } from "@/adapter/in/ui/icons"
import type { ClusterMapModel, MapSelection } from "@/domain/cluster-map"
import { policyRows } from "@/domain/map-policies"

// The list of NetworkPolicies of one namespace, shown in the map's right panel. Pressing a workload
// goes to its explanation.
export function PoliciesResult({
  model,
  namespace,
  onSelect,
  onOpen,
}: {
  model: ClusterMapModel
  namespace: string
  onSelect: (selection: MapSelection) => void
  onOpen: OpenResource
}) {
  const rows = useMemo(() => policyRows(model, namespace), [model, namespace])
  // Do not present "could not be read" as "there is none". The reason appears in the map notes.
  const unread = model.policyGaps.includes("NetworkPolicy")
  if (rows.length === 0)
    return (
      <p className="px-3 py-2 text-muted-foreground">
        {unread
          ? `Cannot tell which NetworkPolicies are in ${namespace}: not all of them could be read`
          : `No NetworkPolicy in ${namespace}`}
      </p>
    )
  const gaps = [
    ...(unread ? ["Not all NetworkPolicies could be read."] : []),
    ...(model.selectionUnsure
      ? ["Not all pods and workloads could be read."]
      : []),
  ]
  return (
    <>
      {gaps.length > 0 && (
        <p className="flex gap-1.5 border-b px-3 py-2 text-xs">
          <WarningIcon className="mt-0.5 size-3 shrink-0 text-warning" />
          {gaps.join(" ")}
        </p>
      )}
      <ul aria-label={`NetworkPolicies in ${namespace}`}>
        {rows.map((row) => (
          <li
            key={row.name}
            className="flex flex-col gap-1 border-b px-3 py-2 text-xs wrap-anywhere"
          >
            <p>
              <MapLink
                kind="NetworkPolicy"
                namespace={namespace}
                name={row.name}
                onOpen={onOpen}
              />{" "}
              <span className="text-muted-foreground">{row.directions}</span>
            </p>
            <p className="text-muted-foreground">Selects {row.selects}</p>
            {row.note && (
              <p className="flex gap-1.5">
                {row.warning && (
                  <WarningIcon className="mt-0.5 size-3 shrink-0 text-warning" />
                )}
                {row.note}
              </p>
            )}
            {row.workloads.length > 0 && (
              <LimitedList
                items={row.workloads}
                limit={10}
                noun="workload"
                of={row.name}
                render={({ workload, running }) => (
                  <li key={workload.key}>
                    <PanelButton
                      variant="ghost"
                      size="xs"
                      className="h-6 w-full justify-start gap-1.5 px-1 font-normal"
                      title={`Select ${workload.kind} ${workload.name}`}
                      onClick={() =>
                        onSelect({ type: "workload", key: workload.key })
                      }
                    >
                      <span className="truncate">
                        {workload.kind} {workload.name}
                      </span>
                      {!running && (
                        <span className="ml-auto shrink-0 text-muted-foreground">
                          no running pods
                        </span>
                      )}
                    </PanelButton>
                  </li>
                )}
              />
            )}
            {row.facts.map((fact) => (
              <p key={fact} className="text-muted-foreground">
                {fact}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </>
  )
}
