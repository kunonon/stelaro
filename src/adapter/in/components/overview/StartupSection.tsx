import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { StartupStages } from "@/adapter/in/components/overview/StartupStages"
import type { DetailSections } from "@/adapter/in/hooks/useDetailSections"

export function StartupSection(
  startup: NonNullable<DetailSections["startup"]>,
) {
  return (
    <OverviewSection id="startup" title="Startup" summary={startup.summary}>
      <StartupStages {...startup} />
    </OverviewSection>
  )
}
