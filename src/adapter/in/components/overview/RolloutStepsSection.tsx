import { dayTime } from "@/adapter/in/components/date-time"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { StageList } from "@/adapter/in/components/overview/StageList"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { ArgoRolloutValue } from "@/adapter/in/hooks/useArgoRollout"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import { StatusDot } from "@/adapter/in/ui/status-dot"

const shown = (value: number | null) => (value === null ? "—" : String(value))

// The current status of an Argo Rollouts Rollout, the numbers of new and old Pods, and the steps
// with the current position
export function RolloutStepsSection({
  rollout: { strategy, state, stages, current, traffic, versions, notes },
  podsError,
  namespace,
  openRelated,
}: {
  rollout: ArgoRolloutValue["steps"]
  // Why the owned Pods could not be read
  podsError: string
  namespace: string
  openRelated: OpenRelated
}) {
  const now = Date.now()
  const { until } = state
  return (
    <OverviewSection
      id="steps"
      title={strategy === "canary" ? "Steps" : "Rollout"}
      summary={state.text}
      problem={state.tone === "failing" ? state.text : undefined}
      initiallyOpen
    >
      <div className="flex flex-col gap-1.5">
        <p className="flex min-w-0 items-center gap-2 font-medium">
          <StatusDot tone={state.tone} />
          <span className="min-w-0 wrap-anywhere">{state.text}</span>
        </p>
        {until !== null && (
          <p className="pl-4.5">
            {until > now
              ? `Continues by itself at ${dayTime(until, now)}`
              : `The pause ended at ${dayTime(until, now)}. Waiting for the controller to continue.`}
          </p>
        )}
        {state.detail && <p className="pl-4.5 wrap-anywhere">{state.detail}</p>}
        {traffic && <p className="pl-4.5">Traffic: {traffic}</p>}
        {notes.map((note) => (
          <p key={note} className="pl-4.5 wrap-anywhere text-muted-foreground">
            {note}
          </p>
        ))}
        {podsError && (
          <p className="pl-4.5 wrap-anywhere text-muted-foreground">
            Could not count pods: {podsError}
          </p>
        )}
        {versions.length > 0 && (
          <SectionTable
            label="Revisions"
            columns={[
              { name: "Revision", cell: ({ role }) => role },
              {
                name: "ReplicaSet",
                // Without Pods the ReplicaSet name is unknown, so the revision hash is shown
                cell: ({ replicaSet, hash }) =>
                  replicaSet ? (
                    <RelatedLink
                      target={{
                        group: "apps",
                        kind: "ReplicaSet",
                        namespace,
                        name: replicaSet,
                      }}
                      openRelated={openRelated}
                    >
                      {replicaSet}
                    </RelatedLink>
                  ) : (
                    `hash ${hash}`
                  ),
              },
              { name: "Pods", cell: ({ pods }) => shown(pods) },
              { name: "Ready", cell: ({ ready }) => shown(ready) },
            ]}
            rows={versions}
            rowKey={({ hash }) => hash}
          />
        )}
        {stages.length > 0 && (
          <div className="mt-1.5">
            <StageList
              label="Steps"
              stages={stages}
              stuck={current}
              mark="Current step"
              openRelated={openRelated}
            />
          </div>
        )}
      </div>
    </OverviewSection>
  )
}
