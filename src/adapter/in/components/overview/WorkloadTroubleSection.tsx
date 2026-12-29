import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { ReasonLine } from "@/adapter/in/components/ReasonLine"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import type { PodGroup } from "@/domain/workload-trouble"

// Number of Pods listed when a row is opened. The rest become a count (all are in the Pods table
// below).
const NAME_LIMIT = 20

function GroupPods({
  group,
  openRelated,
}: {
  group: PodGroup
  openRelated: OpenRelated
}) {
  const rest = group.pods.length - NAME_LIMIT
  return (
    <ul className="flex flex-col gap-1">
      {group.pods.slice(0, NAME_LIMIT).map(({ target, detail }) => (
        <li key={target.name}>
          <RelatedLink target={target} openRelated={openRelated}>
            {target.name}
          </RelatedLink>
          {/* Text that is the same for all Pods is shown on the row */}
          {detail && !group.detail && (
            <p className="whitespace-pre-wrap text-muted-foreground">
              {detail}
            </p>
          )}
        </li>
      ))}
      {rest > 0 && <li>and {rest.toLocaleString("en-US")} more</li>}
    </ul>
  )
}

// Why a workload is not ready. Shown at the top of the overview (same place and same ID as the Pod
// reason section).
export function WorkloadTroubleSection({
  trouble,
  eventsLoading,
  eventsError,
  openRelated,
}: NonNullable<WorkloadSections["trouble"]> & { openRelated: OpenRelated }) {
  const {
    kind,
    summary,
    shortage,
    reasons,
    groups,
    ordered,
    noReason,
    noPods,
  } = trouble
  const columns: SectionColumn<PodGroup>[] = [
    {
      name: "Reason",
      wrap: "wide",
      cell: ({ summary, health }) => (
        <span className="inline-flex items-center gap-2">
          <StatusDot tone={health} />
          {summary}
        </span>
      ),
    },
    {
      name: "Pods",
      cell: ({ pods }) => pods.length,
    },
    ...(groups.some(({ revision }) => revision !== "")
      ? [
          {
            name: "Revision",
            cell: ({ revision, isNew }: PodGroup) =>
              isNew ? `${revision} (new)` : revision,
          },
        ]
      : []),
    ...(groups.some(({ detail, note }) => detail || note)
      ? [
          {
            name: "Message",
            wrap: "wide" as const,
            cell: ({ detail, note }: PodGroup) => (
              <>
                {detail && <p className="whitespace-pre-wrap">{detail}</p>}
                {note && <p className="font-medium">{note}</p>}
              </>
            ),
          },
        ]
      : []),
  ]
  return (
    <OverviewSection
      id="why"
      // A Job is not something that becomes ready, and it is shown only when Pods cannot be created
      title={
        kind === "Job"
          ? noPods
            ? "Why this Job has no pods"
            : "Why this Job is short of pods"
          : `Why this ${kind} is not ready`
      }
      summary={summary}
      initiallyOpen
    >
      <div className="flex flex-col gap-3">
        {shortage && (
          <p>
            {shortage.desired} desired, {shortage.created} {shortage.unit}
            {ordered && (
              <span className="text-muted-foreground">
                . Pods are created one at a time (OrderedReady).
              </span>
            )}
          </p>
        )}
        {reasons.map(({ text, message, source, at }) => (
          <div key={text + source}>
            <ReasonLine tone="failing" text={text} source={source} at={at} />
            {message && (
              <p className="pl-4.5 whitespace-pre-wrap wrap-anywhere">
                {message}
              </p>
            )}
          </div>
        ))}
        {eventsError && (
          <p role="alert" className="break-words text-muted-foreground">
            Events could not be read: {eventsError}
          </p>
        )}
        {eventsLoading && !eventsError && <Loading label="Loading events…" />}
        {groups.length > 0 && (
          <SectionTable
            label="Pods that are not ready"
            columns={columns}
            rows={groups}
            rowKey={({ key }) => key}
            detail={(group) => (
              <GroupPods group={group} openRelated={openRelated} />
            )}
          />
        )}
        {noReason && (
          <p className="text-muted-foreground">No reason was reported</p>
        )}
      </div>
    </OverviewSection>
  )
}
