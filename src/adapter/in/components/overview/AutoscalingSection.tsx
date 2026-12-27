import { FieldList } from "@/adapter/in/components/FieldList"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import type { AutoscalingValue } from "@/adapter/in/hooks/useAutoscaling"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"

const shown = (count: number | null) => (count === null ? "—" : String(count))

// The HorizontalPodAutoscaler's range, current state and reason, and current value and target per
// metric
export function AutoscalingSection({
  autoscaler: { target, min, max, current, metrics },
  namespace,
  desired,
  state: { kind, heading, message },
  openRelated,
}: AutoscalingValue & { openRelated: OpenRelated }) {
  const broken = kind === "failed" || kind === "metrics"
  // An HPA that has never read its metrics writes 0 although it has not decided the replicas. Do
  // not let it read as scaling to 0.
  const undecided = kind === "metrics" && desired === 0 && current !== 0
  return (
    <OverviewSection
      id="autoscaling"
      title="Autoscaling"
      summary={heading}
      problem={broken ? heading : undefined}
      initiallyOpen
    >
      {/* Problem states are shown beside the section heading */}
      {!broken && <p className="font-medium">{heading}</p>}
      {message && (
        <p className="mb-1.5 break-words text-muted-foreground">{message}</p>
      )}
      <FieldList
        openRelated={openRelated}
        fields={[
          {
            label: "Target",
            value: `${target.kind}/${target.name}`,
            target: { ...target, namespace },
          },
          { label: "Range", value: `min ${min}, max ${shown(max)}` },
          {
            label: "Replicas",
            value: `current ${shown(current)}, desired ${undecided ? "not determined" : shown(desired)}`,
          },
        ]}
      />
      {metrics === null ? (
        <p className="mt-1.5 text-muted-foreground">
          Metrics are only shown for autoscaling/v2.
        </p>
      ) : (
        <div className="mt-1.5">
          <SectionTable
            label="Metrics"
            columns={[
              { name: "Metric", cell: ({ label }) => label, wrap: "wide" },
              { name: "Current", cell: ({ current }) => current ?? "Unknown" },
              { name: "Target", cell: ({ target }) => target },
            ]}
            rows={metrics}
            // The same metric can be written twice, so include the position
            rowKey={({ id }, index) => `${index}:${id}`}
          />
        </div>
      )}
    </OverviewSection>
  )
}
