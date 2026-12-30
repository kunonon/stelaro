import { AllocationView } from "@/adapter/in/components/list-views/AllocationView"
import { DeploymentsView } from "@/adapter/in/components/list-views/DeploymentsView"
import { PodCausesView } from "@/adapter/in/components/list-views/PodCausesView"
import { RequestsView } from "@/adapter/in/components/list-views/RequestsView"
import { UnusedView } from "@/adapter/in/components/list-views/UnusedView"
import { UpgradeView } from "@/adapter/in/components/list-views/UpgradeView"
import type { AboutUsage } from "@/adapter/in/components/list-views/UsageNote"
import { WarningsView } from "@/adapter/in/components/list-views/WarningsView"
import type { ListViews } from "@/adapter/in/hooks/useListViews"

// The content of the selected view. To add one, add one line per id that draws
// components/list-views/<topic>View.tsx.
export function ListView({
  id,
  views,
  aboutUsage,
}: {
  id: string
  views: ListViews
  // The button attached to the row giving why usage could not be read
  aboutUsage: AboutUsage
}) {
  if (id === "warnings" && views.warnings)
    return <WarningsView {...views.warnings} />
  if (id === "causes" && views.causes)
    return (
      <PodCausesView groups={views.causes.groups} onOpen={views.causes.open} />
    )
  if (id === "allocation" && views.allocation)
    return <AllocationView {...views.allocation} aboutUsage={aboutUsage} />
  if (id === "upgrade" && views.upgrade)
    return <UpgradeView {...views.upgrade} />
  if (id === "requests" && views.requests)
    return <RequestsView {...views.requests} aboutUsage={aboutUsage} />
  if (id === "deployments" && views.deployments)
    return <DeploymentsView {...views.deployments} />
  if (id === "unused" && views.unused) return <UnusedView {...views.unused} />
  return null
}
