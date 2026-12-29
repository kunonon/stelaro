import { useId, useState } from "react"
import { AllocationGauge } from "@/adapter/in/components/AllocationGauge"
import { dayTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import {
  type AboutUsage,
  UsageNote,
} from "@/adapter/in/components/list-views/UsageNote"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { AllocationViewValue } from "@/adapter/in/hooks/useAllocationView"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import {
  allocationCell,
  freeOf,
  freeSummary,
  type NodeAllocation,
  requestedOf,
} from "@/domain/allocation"
import { errorText } from "@/domain/error-text"
import { formatAmount, resourceName, resourceWord } from "@/domain/pod-requests"
import { asOfNote, cappedNote } from "@/domain/read-note"

const isExtended = (resource: string) => resource.includes("/")

// "Allocation" of the Node list. Choose one resource and show allocation and free capacity per
// Node. Opening a row lists the Pods that reserve it.
export function AllocationView(
  view: AllocationViewValue & { aboutUsage: AboutUsage },
) {
  const { nodes, resources, usages, heldNote, readAt, error } = view
  const [chosen, setChosen] = useState("cpu")
  const selectId = useId()
  const resource = resources.includes(chosen) ? chosen : "cpu"
  // Nodes without the extended resource are not listed; only their count is written
  const having = (nodes ?? []).filter(
    ({ allocatable, capacity }) =>
      !isExtended(resource) ||
      (allocatable.get(resource) ?? 0) > 0 ||
      (capacity.get(resource) ?? 0) > 0,
  )
  const without = (nodes?.length ?? 0) - having.length
  const open = having.filter(({ cordoned }) => !cordoned)
  const cordoned = having.filter((node) => node.cordoned)
  const amount = (value: number | null) =>
    value === null ? "—" : formatAmount(resource, value)
  const counted = !having.some(({ held }) => held === null)
  const columns: SectionColumn<NodeAllocation>[] = [
    {
      name: "Node",
      cell: ({ name }) => name,
      sortValue: ({ name }) => name,
    },
    {
      name: "Allocation",
      cell: (node) => (
        <AllocationGauge
          label={`${resourceName(resource)} of ${node.name}`}
          cell={allocationCell(
            resource,
            node,
            usages.get(node.name)?.get(resource) ?? null,
          )}
        />
      ),
    },
    ...(counted
      ? [
          {
            name: "Requested",
            cell: (node: NodeAllocation) => amount(requestedOf(node, resource)),
            sortValue: (node: NodeAllocation) => requestedOf(node, resource),
          },
        ]
      : []),
    {
      name: "Allocatable",
      // CPU and memory are normally lower by the Node's reservation, so they are not compared with
      // capacity
      cell: ({ allocatable, capacity }) => {
        const usable = allocatable.get(resource) ?? 0
        const all = capacity.get(resource) ?? 0
        return isExtended(resource) && usable < all
          ? `${amount(usable)} of ${amount(all)} allocatable`
          : amount(usable)
      },
      sortValue: ({ allocatable }) => allocatable.get(resource) ?? 0,
    },
    ...(counted
      ? [
          {
            name: "Free",
            cell: (node: NodeAllocation) => amount(freeOf(node, resource)),
            sortValue: (node: NodeAllocation) => freeOf(node, resource),
          },
        ]
      : []),
    {
      name: "Taints",
      cell: ({ taints }) => taints.join(", "),
      wrap: "wide",
    },
  ]
  const tableOf = (label: string, rows: NodeAllocation[]) => (
    // The table takes the full height of its parent. Wrap it in a div without a set height, so that
    // there is only the one outer vertical scroll.
    <div>
      <SectionTable
        label={label}
        columns={columns}
        rows={rows}
        rowKey={({ name }) => name}
        detail={(node) => (
          <Holders node={node} resource={resource} view={view} />
        )}
      />
    </div>
  )
  const note = (text: string) => (
    <p key={text} className="pb-2 text-sm break-words text-muted-foreground">
      {text}
    </p>
  )
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3">
      {error && (
        <p role="alert" className="pb-2 text-sm break-words text-destructive">
          {errorText(error)}
        </p>
      )}
      {!error && !nodes && (
        <p className="text-sm">
          <Loading label="Reading nodes and pods…" />
        </p>
      )}
      {nodes && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-2 text-sm">
            <label htmlFor={selectId} className="text-muted-foreground">
              Resource
            </label>
            <NativeSelect
              id={selectId}
              size="sm"
              value={resource}
              onChange={(event) => setChosen(event.target.value)}
            >
              {resources.map((name) => (
                <NativeSelectOption key={name} value={name}>
                  {resourceName(name)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {readAt !== null && (
              <span className="text-muted-foreground">
                {asOfNote(dayTime(readAt, Date.now()))}
              </span>
            )}
          </div>
          {freeSummary(open, resource).map((text, at) =>
            at === 0 ? (
              <p key={text} className="pb-2 text-sm">
                {text}
              </p>
            ) : (
              note(text)
            ),
          )}
          {heldNote && note(heldNote)}
          {view.usageError && !isExtended(resource) && (
            <UsageNote
              text={`Usage is not available: ${view.usageError}`}
              about={view.aboutUsage}
            />
          )}
          {view.truncated && note(cappedNote("nodes"))}
          {/* Devices allocated only through DRA do not appear in the choices, so this is written
              whichever resource is selected */}
          {view.hasClaims &&
            note(
              "Devices allocated through resource claims (DRA) are not counted.",
            )}
          {without > 0 &&
            note(
              `${without === 1 ? "1 node does" : `${without.toLocaleString("en-US")} nodes do`} not have ${resource} and ${without === 1 ? "is" : "are"} not listed.`,
            )}
          {nodes.length === 0 &&
            note(view.total > 0 ? "No nodes match the search" : "No nodes")}
          {open.length > 0 && tableOf("Allocation", open)}
          {cordoned.length > 0 && (
            <>
              <h3 className="pt-4 pb-1 text-sm font-medium">Cordoned nodes</h3>
              {note(
                "New pods are not placed here, so these nodes are not in the free amount.",
              )}
              {tableOf("Cordoned nodes", cordoned)}
            </>
          )}
        </>
      )}
    </div>
  )
}

// Pods reserving the resource, listed from the largest
function Holders({
  node,
  resource,
  view: { openRelated },
}: {
  node: NodeAllocation
  resource: string
  view: AllocationViewValue
}) {
  const holders = (node.held?.pods ?? [])
    .map((pod) => ({ ...pod, amount: pod.amounts.get(resource) ?? 0 }))
    .filter(({ amount }) => amount > 0)
    .sort((a, b) => b.amount - a.amount)
  return (
    <>
      <p>
        <RelatedLink
          target={{ group: "", kind: "Node", namespace: null, name: node.name }}
          openRelated={openRelated}
        >
          {`node/${node.name}`}
        </RelatedLink>
      </p>
      {node.held && holders.length === 0 && (
        <p className="text-muted-foreground">
          No pod on this node requests {resourceWord(resource)}.
        </p>
      )}
      <ul className="pl-3">
        {holders.map(({ row, amount, daemonSet }) => (
          <li key={row.key}>
            {formatAmount(resource, amount)}{" "}
            <RelatedLink
              target={{
                group: "",
                kind: "Pod",
                namespace: row.namespace,
                name: row.name,
              }}
              openRelated={openRelated}
            >
              {`pod/${row.name}`}
            </RelatedLink>
            {` in ${row.namespace}`}
            {daemonSet && " (DaemonSet)"}
          </li>
        ))}
      </ul>
    </>
  )
}
