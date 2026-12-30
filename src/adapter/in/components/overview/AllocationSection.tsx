import { AllocationGauge } from "@/adapter/in/components/AllocationGauge"
import { Loading } from "@/adapter/in/components/Loading"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import type { NodeAllocationValue } from "@/adapter/in/hooks/useNodeAllocation"
import {
  allocationCell,
  freeOf,
  heldNote,
  shownResources,
} from "@/domain/allocation"
import { formatAmount, resourceName } from "@/domain/pod-requests"

// Per Node resource: total requests, usage and free capacity (corresponds to Allocated resources in
// kubectl describe node)
export function AllocationSection({
  allocation,
  usage,
  usageError,
  truncated,
  podsError,
  showPods,
}: NodeAllocationValue & {
  // Why the placed Pods could not be read
  podsError: string
}) {
  const { held, allocatable } = allocation
  const written = (resource: string, amount: number | null | undefined) =>
    amount === null || amount === undefined
      ? "—"
      : formatAmount(resource, amount)
  const amounts = (
    name: string,
    of: (resource: string) => number | null | undefined,
  ): SectionColumn<string> => ({
    name,
    cell: (resource) => written(resource, of(resource)),
  })
  const columns: SectionColumn<string>[] = [
    { name: "Resource", cell: resourceName },
    {
      name: "Allocation",
      cell: (resource) => (
        <AllocationGauge
          label={`${resourceName(resource)} of ${allocation.name}`}
          cell={allocationCell(
            resource,
            allocation,
            usage?.get(resource) ?? null,
          )}
        />
      ),
    },
    // If not all Pods have been read, do not show the columns derived from requests
    ...(held
      ? [
          amounts("Requested", (resource) => held.requested.get(resource) ?? 0),
          amounts(
            "By DaemonSets",
            (resource) => held.daemonSets.get(resource) ?? 0,
          ),
        ]
      : []),
    amounts("Usage", (resource) => usage?.get(resource)),
    amounts("Allocatable", (resource) => allocatable.get(resource) ?? 0),
    ...(held
      ? [amounts("Free", (resource) => freeOf(allocation, resource))]
      : []),
  ]
  // Even if a refresh fails, the previously read Pod table remains
  const readBefore = held !== null || truncated
  return (
    <OverviewSection
      id="allocation"
      title="Allocation"
      // The reason is shown inside. Even when closed, the heading keeps saying it could not be
      // read.
      problem={
        podsError
          ? readBefore
            ? "Could not refresh"
            : "Could not read"
          : undefined
      }
      initiallyOpen
    >
      {podsError && readBefore && (
        <p role="alert" className="mb-1.5 wrap-anywhere text-destructive">
          Could not refresh pods: {podsError}
        </p>
      )}
      {!held && !podsError && !truncated && (
        <Loading label="Reading pods of this node…" />
      )}
      {!held && (podsError || truncated) && (
        <p className="mb-1.5 wrap-anywhere text-muted-foreground">
          {heldNote(truncated ? "" : podsError)}
        </p>
      )}
      {usageError && (
        <p className="mb-1.5 wrap-anywhere text-muted-foreground">
          Usage is not available: {usageError}
        </p>
      )}
      <SectionTable
        label="Allocation"
        columns={columns}
        rows={shownResources(allocation)}
        rowKey={(resource) => resource}
      />
      <div className="mt-1.5">
        <JumpButton onClick={showPods}>Show pods</JumpButton>
      </div>
    </OverviewSection>
  )
}
