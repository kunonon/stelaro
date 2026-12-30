import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ServiceSections } from "@/adapter/in/hooks/useServiceEndpoints"
import { WarningIcon } from "@/adapter/in/ui/icons"
import { cappedNote, unreadNote } from "@/domain/read-note"
import type { SelectedWorkload } from "@/domain/service-workloads"

// Workloads that have Pods matching the Service selector, and the number of Pods
export function ServiceWorkloadsSection({
  rows,
  cautions,
  summary,
  podsError,
  loading,
  ownersError,
  truncated,
  readAt,
  openRelated,
}: NonNullable<ServiceSections["workloads"]> & {
  openRelated: OpenRelated
}) {
  return (
    <OverviewSection
      id="workloads"
      title="Selected workloads"
      summary={summary}
      error={podsError && unreadNote("pods", podsError)}
      readAt={readAt}
      initiallyOpen
    >
      {loading ? (
        <Loading label="Reading workloads…" />
      ) : rows.length === 0 ? null : (
        <div className="flex flex-col gap-1.5">
          {cautions.map((caution) => (
            <p key={caution} className="flex gap-1.5">
              <WarningIcon className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <span className="min-w-0 wrap-anywhere">{caution}</span>
            </p>
          ))}
          <SectionTable
            label="Selected workloads"
            columns={[
              {
                name: "Kind",
                cell: ({ target }: SelectedWorkload) => target.kind,
              },
              {
                name: "Name",
                wrap: "wide",
                cell: ({ target }) => (
                  <RelatedLink target={target} openRelated={openRelated}>
                    {target.name}
                  </RelatedLink>
                ),
              },
              { name: "Pods", cell: ({ pods }) => pods },
              ...(rows.some(({ facts }) => facts.length > 0)
                ? [
                    {
                      name: "Ports",
                      wrap: "wide" as const,
                      cell: ({ facts }: SelectedWorkload) =>
                        facts.map((fact) => <div key={fact}>{fact}</div>),
                    },
                  ]
                : []),
            ]}
            rows={rows}
            rowKey={({ key }) => key}
          />
          {ownersError && (
            <p className="break-words text-muted-foreground">
              ReplicaSets are shown instead of their owners.{" "}
              {unreadNote("ReplicaSets", ownersError)}
            </p>
          )}
          {truncated && (
            <p className="text-muted-foreground">{cappedNote("pods")}</p>
          )}
        </div>
      )}
    </OverviewSection>
  )
}
