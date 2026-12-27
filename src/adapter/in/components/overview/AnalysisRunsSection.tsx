import { Elapsed } from "@/adapter/in/components/Elapsed"
import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { ArgoRolloutValue } from "@/adapter/in/hooks/useArgoRollout"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import { ARGO_ROLLOUTS_GROUP } from "@/domain/argo-rollout"
import { cappedNote } from "@/domain/read-note"

// Results of the AnalysisRuns created by a Rollout, newest first
export function AnalysisRunsSection({
  runs,
  truncated,
  loading,
  readAt,
  error,
  namespace,
  openRelated,
}: NonNullable<ArgoRolloutValue["analysis"]> & {
  namespace: string
  openRelated: OpenRelated
}) {
  const failed =
    runs?.filter(({ phase }) => phase === "Failed" || phase === "Error")
      .length ?? 0
  return (
    <OverviewSection
      id="analysis-runs"
      title="Analysis runs"
      count={runs ? `${runs.length}${truncated ? "+" : ""}` : undefined}
      problem={failed > 0 ? `${failed} failed` : undefined}
      readAt={readAt}
      error={error && `Could not read analysis runs: ${error}`}
      initiallyOpen
    >
      {!runs && loading && <Loading label="Reading analysis runs…" />}
      {truncated && (
        <p className="mb-1.5 text-muted-foreground">
          {cappedNote("analysis runs")}
        </p>
      )}
      {runs?.length === 0 && !truncated && (
        <p className="text-muted-foreground">No analysis runs</p>
      )}
      {runs && runs.length > 0 && (
        <SectionTable
          label="Analysis runs"
          columns={[
            {
              name: "Name",
              cell: ({ name }) => (
                <RelatedLink
                  target={{
                    group: ARGO_ROLLOUTS_GROUP,
                    kind: "AnalysisRun",
                    namespace,
                    name,
                  }}
                  openRelated={openRelated}
                >
                  {name}
                </RelatedLink>
              ),
              wrap: "narrow",
            },
            { name: "For", cell: ({ source }) => source || "—" },
            { name: "Result", cell: ({ phase }) => phase },
            {
              name: "Started",
              cell: ({ startedAt }) => <Elapsed at={startedAt} />,
            },
            {
              name: "Metrics",
              cell: ({ message, metrics }) => (
                <>
                  {message && <div>{message}</div>}
                  {metrics.map((metric) => (
                    <div key={metric}>{metric}</div>
                  ))}
                </>
              ),
              wrap: "wide",
            },
          ]}
          rows={runs}
          rowKey={({ uid }) => uid}
        />
      )}
    </OverviewSection>
  )
}
