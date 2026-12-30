import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { AppliedSectionValue } from "@/adapter/in/hooks/useAppliedPolicies"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { AppliedLine } from "@/domain/applied"

// The Services, HPAs, PodDisruptionBudgets and NetworkPolicies that apply to a workload
export function AppliedSection({
  initiallyOpen,
  lines,
  unmatched,
  unread,
  capped,
  loading,
  readAt,
  openRelated,
}: Omit<AppliedSectionValue, "refresh"> & { openRelated: OpenRelated }) {
  return (
    <OverviewSection
      id="applied"
      title="Applied to this workload"
      readAt={readAt}
      initiallyOpen={initiallyOpen}
    >
      <div className="flex flex-col gap-1.5">
        {lines.length > 0 && (
          <SectionTable
            label="Applied to this workload"
            columns={[
              { name: "Kind", cell: ({ target }: AppliedLine) => target.kind },
              {
                name: "Name",
                wrap: "wide",
                cell: ({ target }) => (
                  <RelatedLink target={target} openRelated={openRelated}>
                    {target.name}
                  </RelatedLink>
                ),
              },
              { name: "Effect", wrap: "wide", cell: ({ effect }) => effect },
              { name: "Applies because", wrap: "wide", cell: ({ why }) => why },
            ]}
            rows={lines}
            rowKey={({ key }) => key}
          />
        )}
        {loading && (
          <Loading label="Reading services, autoscalers, budgets, and policies…" />
        )}
        {unmatched && (
          <p className="text-muted-foreground">
            The pod template is not in this resource, so Services,
            PodDisruptionBudgets, and NetworkPolicies cannot be matched.
          </p>
        )}
        {[...unread, ...capped].map((text) => (
          <p key={text} className="break-words text-muted-foreground">
            {text}
          </p>
        ))}
        {/* If any kind could not be read, or not fully read, do not say there is none */}
        {lines.length === 0 &&
          !loading &&
          !unmatched &&
          unread.length === 0 &&
          capped.length === 0 && (
            <p className="text-muted-foreground">
              No Service, HorizontalPodAutoscaler, PodDisruptionBudget, or
              NetworkPolicy in this namespace applies.
            </p>
          )}
      </div>
    </OverviewSection>
  )
}
