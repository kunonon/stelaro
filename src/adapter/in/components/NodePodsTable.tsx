import { useId, useState } from "react"
import { AllocationGauge } from "@/adapter/in/components/AllocationGauge"
import { PodGrid, PodsStatus, TwoLines } from "@/adapter/in/components/PodGrid"
import type { PodsTableProps } from "@/adapter/in/components/PodsTable"
import {
  type PodColumn,
  twoLineWidth,
} from "@/adapter/in/components/pod-column"
import { UsageGauge } from "@/adapter/in/components/UsageGauge"
import type { NodeAllocationValue } from "@/adapter/in/hooks/useNodeAllocation"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { allocationCell, heldText } from "@/domain/allocation"
import { cellText, type Sort, sortRows, sortValue } from "@/domain/columns"
import { type EvictionPlace, evictionOrder } from "@/domain/eviction-order"
import {
  formatAmount,
  holdsResources,
  resourceName,
  scheduledRequests,
} from "@/domain/pod-requests"
import type { ResourceRow, ResourceTable } from "@/domain/resource"
import { podKey, rowUsage } from "@/domain/usage"

const TITLE = "Pods on this node"

type Place = EvictionPlace<ResourceRow>

// So that everything up to Memory is visible without horizontal scrolling in the minimum-width
// window, put Namespace under Name and the eviction order reason under Memory. Namespace order is
// chosen with Order.
function columnsOf(
  table: ResourceTable,
  usages: NodeAllocationValue["podUsages"],
): PodColumn<Place>[] {
  const plain = (name: string): PodColumn<Place> => ({
    name,
    cell: ({ pod }) => cellText(table, pod, name),
    sortValue: ({ pod }) => sortValue(cellText(table, pod, name)),
    width: ({ pod }) => cellText(table, pod, name).length,
  })
  const usageOf = (pod: ResourceRow) =>
    usages?.get(podKey(pod.namespace, pod.name))
  const amount = (name: string, resource: "cpu" | "memory") => {
    // Write requests so that it is clear which Pods take up space even without usage.
    const requested = (pod: ResourceRow) => {
      // Finished Pods no longer take up space.
      if (!holdsResources(pod.object)) return "—"
      const value = scheduledRequests(pod.object).get(resource)
      return value ? `${formatAmount(resource, value)} requested` : "No request"
    }
    // For Pods without a usage bar, also write here the limits that would go in the bar's
    // description.
    const limit = ({ object, resources }: ResourceRow) => {
      if (!resources || !holdsResources(object)) return ""
      const value = resources[`${resource}Limit`]
      return value === null
        ? "No limit"
        : `${formatAmount(resource, value)} limit`
    }
    const second = ({ pod, note }: Place) =>
      [resource === "memory" && note, !usageOf(pod) && limit(pod)]
        .filter(Boolean)
        .join(" · ")
    return {
      name,
      cell: (place: Place) => {
        const { pod } = place
        const usage = usageOf(pod)
        const value = usage ? (
          <UsageGauge
            label={`${name} of ${pod.name}`}
            cell={rowUsage(usage, pod.resources, pod.containerLimits)[resource]}
          />
        ) : (
          requested(pod)
        )
        const under = second(place)
        return under ? <TwoLines first={value} second={under} /> : value
      },
      // In requests order if usage could not be read.
      sortValue: ({ pod }: Place) =>
        usages
          ? (usageOf(pod)?.[resource] ?? null)
          : holdsResources(pod.object)
            ? (scheduledRequests(pod.object).get(resource) ?? null)
            : null,
      width: (place: Place) =>
        twoLineWidth(
          usageOf(place.pod) ? "x".repeat(16) : requested(place.pod),
          second(place),
        ),
    }
  }
  return [
    {
      name: "Name",
      cell: ({ pod }) => (
        <TwoLines first={pod.name} second={pod.namespace ?? ""} />
      ),
      sortValue: ({ pod }) => pod.name,
      width: ({ pod }) => twoLineWidth(pod.name, pod.namespace ?? ""),
    },
    // Placed next to the name so that which Pods take up space is visible without horizontal
    // scrolling even with long names.
    amount("CPU", "cpu"),
    amount("Memory", "memory"),
    plain("Ready"),
    plain("Status"),
    plain("Restarts"),
    plain("Age"),
  ]
}

// Node Pods tab. Shows how full the Node is at the top and the Pods placed on it below, with the
// same bars and row colors as the Pod list.
export function NodePodsTable({
  table,
  error,
  onRetry,
  onOpen,
  node,
}: PodsTableProps & { node: NodeAllocationValue }) {
  const { allocation, usage, usageError, podUsages, podUsageError } = node
  const [chosen, setChosen] = useState("namespace")
  const [sort, setSort] = useState<Sort | null>(null)
  const orderId = useId()
  // Sorting with only some Pods could leave out the Pods evicted first.
  const blocked = podUsageError
    ? `usage could not be read: ${podUsageError}`
    : table?.truncated
      ? "only some of the pods were read"
      : podUsages
        ? ""
        : "usage has not been read yet"
  const evicting = chosen === "eviction" && blocked === ""
  const rows: Place[] = !table
    ? []
    : evicting
      ? evictionOrder(
          table.rows,
          ({ object }) => object,
          (pod) =>
            podUsages?.get(podKey(pod.namespace, pod.name))?.memory ?? null,
        )
      : sortRows(table.rows, ({ namespace }) => namespace, false).map(
          (pod) => ({ pod, note: "" }),
        )
  return (
    <>
      <ul className="mb-3 flex flex-col gap-1">
        {["cpu", "memory", "pods"].map((resource) => (
          <li key={resource} className="flex flex-wrap items-center gap-x-3">
            <span className="w-16 text-muted-foreground">
              {resourceName(resource)}
            </span>
            <AllocationGauge
              label={`${resourceName(resource)} of ${allocation.name}`}
              cell={allocationCell(
                resource,
                allocation,
                usage?.get(resource) ?? null,
              )}
            />
            <span className="text-muted-foreground">
              {heldText(allocation, resource)}
            </span>
          </li>
        ))}
      </ul>
      {/* PodsStatus below writes the reason it could not be read and the limit. */}
      {!allocation.held && (table?.truncated || error) && (
        <p className="mb-1.5 text-muted-foreground">
          The total of requests is not shown.
        </p>
      )}
      {usageError && usageError !== podUsageError && (
        <p className="mb-1.5 wrap-anywhere text-muted-foreground">
          Usage of the node is not available: {usageError}
        </p>
      )}
      {podUsageError && (
        <p className="mb-1.5 wrap-anywhere text-muted-foreground">
          Usage is not available, so requests and limits are shown instead:{" "}
          {podUsageError}
        </p>
      )}
      <PodsStatus table={table} error={error} onRetry={onRetry} />
      {table?.rows.length === 0 && (
        <p className="text-muted-foreground">No pods</p>
      )}
      {table && table.rows.length > 0 && (
        <>
          <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <label htmlFor={orderId} className="text-muted-foreground">
              Order
            </label>
            <NativeSelect
              id={orderId}
              size="sm"
              value={evicting ? "eviction" : sort ? "column" : "namespace"}
              onChange={(event) => {
                setChosen(event.target.value)
                setSort(null)
              }}
            >
              {/* Shown only while sorting by heading. Do not show a name different from the
                  chosen order. */}
              {sort && (
                <NativeSelectOption value="column">
                  Column heading
                </NativeSelectOption>
              )}
              <NativeSelectOption value="namespace">
                Namespace
              </NativeSelectOption>
              <NativeSelectOption value="eviction" disabled={blocked !== ""}>
                Likely eviction order
              </NativeSelectOption>
            </NativeSelect>
            {/* The usage failure is shown above. */}
            {blocked && !podUsageError && (
              <span className="text-muted-foreground">
                Likely eviction order is not available, because {blocked}.
              </span>
            )}
          </div>
          {evicting && (
            <p className="mb-1.5 text-muted-foreground">
              An estimate for when the node runs out of memory. It uses values
              from metrics-server. The kubelet measures usage on its own, so the
              order can differ.
            </p>
          )}
          <PodGrid
            title={TITLE}
            table={table}
            rows={rows}
            columns={columnsOf(table, podUsages)}
            rowOf={({ pod }) => pod}
            sort={sort}
            // Once sorted by heading, it is no longer eviction order.
            onSort={(next) => {
              setChosen("namespace")
              setSort(next)
            }}
            fill
            onOpen={onOpen}
          />
        </>
      )}
    </>
  )
}
