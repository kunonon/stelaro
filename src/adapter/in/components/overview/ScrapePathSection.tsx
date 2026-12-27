import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { StageList } from "@/adapter/in/components/overview/StageList"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ScrapePathValue } from "@/adapter/in/hooks/useScrapePath"

// Whether a ServiceMonitor or PodMonitor reaches its scrape. Even if every stage passes, it says
// that successful scraping was not verified.
export function ScrapePathSection({
  path,
  loading,
  readAt,
  error,
  openRelated,
}: Omit<ScrapePathValue, "refresh"> & { openRelated: OpenRelated }) {
  return (
    <OverviewSection
      id="scrape-path"
      title="Scrape path"
      readAt={readAt}
      error={error}
      initiallyOpen
    >
      {!path ? (
        loading && <Loading label="Reading Prometheus resources…" />
      ) : (
        <>
          <StageList label="Scrape path" openRelated={openRelated} {...path} />
          <p className="mt-1.5 text-muted-foreground">
            This does not confirm that metrics were collected. Network policies,
            authentication, and the permissions of Prometheus are not checked.
          </p>
        </>
      )}
    </OverviewSection>
  )
}
