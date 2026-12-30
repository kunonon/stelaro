import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { namesText, type RbacRule, resourcesText } from "@/domain/rbac"

// The rules of a Role or ClusterRole
export function RulesSection({ rules }: { rules: readonly RbacRule[] }) {
  return (
    <OverviewSection
      id="rules"
      title="Rules"
      summary={String(rules.length)}
      initiallyOpen
    >
      <SectionTable
        label="Rules"
        columns={[
          {
            name: "Resources",
            cell: (rule: RbacRule) => resourcesText(rule),
            wrap: "wide",
          },
          {
            name: "Verbs",
            cell: ({ verbs }) => (
              <div className="min-w-36">{verbs.join(", ")}</div>
            ),
            wrap: "narrow",
          },
          {
            name: "Names",
            cell: (rule) => <div className="min-w-28">{namesText(rule)}</div>,
            wrap: "narrow",
          },
        ]}
        rows={rules}
        // The same rule can appear more than once. The table is rebuilt on every re-read.
        rowKey={(_, index) => String(index)}
      />
    </OverviewSection>
  )
}
