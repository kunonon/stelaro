import { type ReactNode, use } from "react"
import { CopyButton } from "@/adapter/in/components/CopyButton"
import { dayTime } from "@/adapter/in/components/date-time"
import { Elapsed } from "@/adapter/in/components/Elapsed"
import { FieldList } from "@/adapter/in/components/FieldList"
import { FindLabelButton } from "@/adapter/in/components/FindLabelButton"
import { Loading } from "@/adapter/in/components/Loading"
import { AllocationSection } from "@/adapter/in/components/overview/AllocationSection"
import { AnalysisRunsSection } from "@/adapter/in/components/overview/AnalysisRunsSection"
import { AppliedSection } from "@/adapter/in/components/overview/AppliedSection"
import { AttemptsSection } from "@/adapter/in/components/overview/AttemptsSection"
import { AutoscalingSection } from "@/adapter/in/components/overview/AutoscalingSection"
import { BackupsSection } from "@/adapter/in/components/overview/BackupsSection"
import { BoundToSection } from "@/adapter/in/components/overview/BoundToSection"
import { CertificateSection } from "@/adapter/in/components/overview/CertificateSection"
import { ContainersSection } from "@/adapter/in/components/overview/ContainersSection"
import { CrdVersionsSection } from "@/adapter/in/components/overview/CrdVersionsSection"
import { DaemonNodesSection } from "@/adapter/in/components/overview/DaemonNodesSection"
import { DataSection } from "@/adapter/in/components/overview/DataSection"
import { EndpointsSection } from "@/adapter/in/components/overview/EndpointsSection"
import { EnvironmentSection } from "@/adapter/in/components/overview/EnvironmentSection"
import { FieldManagersSection } from "@/adapter/in/components/overview/FieldManagersSection"
import { FluxSection } from "@/adapter/in/components/overview/FluxSection"
import { GpuLines } from "@/adapter/in/components/overview/GpuLines"
import { IssuanceSection } from "@/adapter/in/components/overview/IssuanceSection"
import { KindSection } from "@/adapter/in/components/overview/KindSection"
import { ListenersSection } from "@/adapter/in/components/overview/ListenersSection"
import {
  ClaimPodSelect,
  ClaimUsageLines,
  DiskLines,
  ThrottlingLines,
} from "@/adapter/in/components/overview/MeasureResults"
import { NamespaceRemainsSection } from "@/adapter/in/components/overview/NamespaceRemainsSection"
import { NodeComparisonSection } from "@/adapter/in/components/overview/NodeComparisonSection"
import { NodeStuckSection } from "@/adapter/in/components/overview/NodeStuckSection"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { ParentsSection } from "@/adapter/in/components/overview/ParentsSection"
import { QueueSection } from "@/adapter/in/components/overview/QueueSection"
import { QuotaUseSection } from "@/adapter/in/components/overview/QuotaUseSection"
import { ReferencesSection } from "@/adapter/in/components/overview/ReferencesSection"
import { ReportsSection } from "@/adapter/in/components/overview/ReportsSection"
import { RolloutSection } from "@/adapter/in/components/overview/RolloutSection"
import { RolloutStepsSection } from "@/adapter/in/components/overview/RolloutStepsSection"
import { RoomToGrowSection } from "@/adapter/in/components/overview/RoomToGrowSection"
import { RoutesSection } from "@/adapter/in/components/overview/RoutesSection"
import { RulesSection } from "@/adapter/in/components/overview/RulesSection"
import { ScheduleSection } from "@/adapter/in/components/overview/ScheduleSection"
import { ScrapePathSection } from "@/adapter/in/components/overview/ScrapePathSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { SecuritySection } from "@/adapter/in/components/overview/SecuritySection"
import { ServiceWorkloadsSection } from "@/adapter/in/components/overview/ServiceWorkloadsSection"
import { StartupSection } from "@/adapter/in/components/overview/StartupSection"
import { StorageSection } from "@/adapter/in/components/overview/StorageSection"
import { SubjectsSection } from "@/adapter/in/components/overview/SubjectsSection"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import { TemplateDiffSection } from "@/adapter/in/components/overview/TemplateDiffSection"
import { UsageHistory } from "@/adapter/in/components/overview/UsageHistory"
import { UsedBySection } from "@/adapter/in/components/overview/UsedBySection"
import { VolumesSection } from "@/adapter/in/components/overview/VolumesSection"
import { WebhooksSection } from "@/adapter/in/components/overview/WebhooksSection"
import { WorkloadTroubleSection } from "@/adapter/in/components/overview/WorkloadTroubleSection"
import {
  PodsTable,
  type PodsTableProps,
} from "@/adapter/in/components/PodsTable"
import {
  PodTroubleSection,
  type PodTroubleSectionProps,
} from "@/adapter/in/components/PodTroubleSection"
import { UsageGauge } from "@/adapter/in/components/UsageGauge"
import type {
  DetailSections,
  OpenPermissions,
  OpenRelated,
} from "@/adapter/in/hooks/useDetailSections"
import { Button } from "@/adapter/in/ui/button"
import { CHECKING_MANAGERS, referenceLines } from "@/domain/managed-by"
import type {
  OverviewCondition,
  OverviewField,
  OverviewTaint,
  ResourceOverview,
} from "@/domain/overview"
import type { ResizeKey } from "@/domain/pod-resize"
import { asOfNote } from "@/domain/read-note"
import { POD_KIND } from "@/domain/resource"
import type { Label } from "@/domain/row-labels"
import { resourceLines } from "@/domain/usage"

export interface OverviewNotice {
  text: string
  // Whether this is a notice of a failed re-read.
  failed?: boolean
}

// Values often pasted into other tools. Other values are selected and copied.
const COPIED_FIELDS = ["Pod IP", "Node", "UID"]

// Items present for every kind. Items not usually needed (folded) are folded under "Show all".
function Details({
  fields,
  openRelated,
  onCopy,
}: {
  fields: OverviewField[]
  openRelated: OpenRelated
  onCopy?: (text: string) => Promise<void>
}) {
  const { isOpen, setOpen } = use(SectionStateContext)
  if (fields.length === 0) return null
  const all = isOpen("details:all")
  const folds = fields.some(({ folded }) => folded)
  return (
    <OverviewSection id="details" title="Details" initiallyOpen>
      <FieldList
        fields={all ? fields : fields.filter(({ folded }) => !folded)}
        openRelated={openRelated}
        actionOf={
          onCopy &&
          (({ label, value }) =>
            COPIED_FIELDS.includes(label) && (
              <CopyButton
                label={`Copy ${label}`}
                text={value}
                onCopy={onCopy}
              />
            ))
        }
      />
      {folds && (
        <Button
          variant="outline"
          size="xs"
          className="mt-1.5"
          onClick={() => setOpen("details:all", !all)}
        >
          {all ? "Show less" : "Show all"}
        </Button>
      )}
    </OverviewSection>
  )
}

// Right after the kind and the being-deleted mark, insert parties that could revert a change, and
// owners that are not the controller. If examining finds no party, the item is not shown at all.
const HEADING_FIELDS = ["Kind", "API version", "Deletion timestamp"]
function withManagedBy(
  fields: OverviewField[],
  managedBy: DetailSections["managedBy"],
): OverviewField[] {
  if (!managedBy) return fields
  const at = fields.findIndex(({ label }) => !HEADING_FIELDS.includes(label))
  const split = at < 0 ? fields.length : at
  const added = [
    {
      label: "Managed by",
      lines: [
        ...managedBy.lines,
        ...(managedBy.checking
          ? [[{ text: CHECKING_MANAGERS, muted: true }]]
          : []),
      ],
    },
    { label: "Owner", lines: referenceLines(managedBy.value) },
  ]
  return [
    ...fields.slice(0, split),
    ...added
      .filter(({ lines }) => lines.length > 0)
      .map((field) => ({ ...field, value: "" })),
    ...fields.slice(split),
  ]
}

// Adds the leader Pod last. If there is no Lease held by a child Pod, the item is not shown at all.
// When it could not be read, we cannot say there is none, so show the reason.
function withLeader(
  fields: OverviewField[],
  leader: DetailSections["leader"],
): OverviewField[] {
  if (!leader) return fields
  const lines = [
    ...leader.lines.map((text) => [{ text }]),
    ...(leader.error
      ? [[{ text: `Could not read leases: ${leader.error}`, muted: true }]]
      : []),
  ]
  return lines.length > 0
    ? [
        ...fields,
        {
          label: "Leader",
          value: "",
          lines,
        },
      ]
    : fields
}

// Adds last the conditions under which a finished Job is removed.
function withCleanup(
  fields: OverviewField[],
  cleanup: DetailSections["cleanup"],
): OverviewField[] {
  return cleanup
    ? [
        ...fields,
        {
          label: "Cleanup",
          value: "",
          lines: cleanup.lines.map((text) => [{ text }]),
        },
      ]
    : fields
}

// When and why the newest Pod was created. Even when the reason cannot be determined, write that
// and keep it.
function withNewestPod(
  fields: OverviewField[],
  newest: DetailSections["newestPod"],
): OverviewField[] {
  if (!newest) return fields
  const { pod, reason, basis } = newest
  return [
    ...fields,
    {
      label: "Newest pod",
      value: "",
      lines: [
        ...(pod
          ? [
              [
                {
                  text: pod.name,
                  target: {
                    group: POD_KIND.group,
                    kind: POD_KIND.kind,
                    namespace: pod.namespace,
                    name: pod.name,
                  },
                },
                {
                  text: `, created ${dayTime(Date.parse(pod.created), Date.now())}`,
                },
              ],
            ]
          : []),
        [{ text: reason }],
        ...basis.map((text) => [{ text, muted: true }]),
      ],
    },
  ]
}

// Cloud role annotation and the settings injected into the Pod. If neither, the item is not shown
// at all. When the ServiceAccount could not be read, we cannot say there is no annotation, so show
// the reason.
function withCloudIdentity(
  fields: OverviewField[],
  section: DetailSections["serviceAccount"],
): OverviewField[] {
  if (!section) return fields
  const lines = [
    ...section.lines.map((text) => [{ text }]),
    ...(section.error
      ? [
          [
            {
              text: `Could not read the ServiceAccount: ${section.error}`,
              muted: true,
            },
          ],
        ]
      : []),
  ]
  return lines.length > 0
    ? [...fields, { label: "Cloud identity", value: "", lines }]
    : fields
}

// Sections of only name-value pairs (Labels, Annotations). Closed, showing only the count.
function Pairs({
  id,
  title,
  fields,
  actionOf,
  onOpenUrl,
}: {
  id: string
  title: string
  fields: OverviewField[]
  actionOf?: (field: OverviewField) => ReactNode
  onOpenUrl?: (url: string) => void
}) {
  if (fields.length === 0) return null
  return (
    <OverviewSection id={id} title={title} summary={String(fields.length)}>
      <FieldList fields={fields} actionOf={actionOf} onOpenUrl={onOpenUrl} />
    </OverviewSection>
  )
}

const shown = (value: string | null) => value ?? "—"

// requests, limits, and usage per container (equivalent to kubectl top pod --containers).
function Resources({
  usage,
  error,
  summary,
  problem,
  notice,
  inUse,
  lost,
  live,
  action,
  measures,
  gpu,
  history,
}: Omit<NonNullable<DetailSections["resources"]>, "refresh"> & {
  // Actions placed at the top of the section (Resize… and measurement only when pressed).
  action?: ReactNode
  measures: DetailSections["measures"]
  gpu: DetailSections["gpu"]
  history: DetailSections["history"]
}) {
  // Specified value. While a different value is in effect, list it in the lower tier.
  const given = (name: string, key: ResizeKey, value: string | null) => {
    const actual = inUse.get(name)?.[key]
    return (
      <>
        {shown(value)}
        {actual && (
          <div className="text-xs text-muted-foreground">In use: {actual}</div>
        )}
      </>
    )
  }
  return (
    <OverviewSection
      id="resources"
      title="Resources"
      summary={summary}
      problem={problem}
      initiallyOpen
      error={error && `Could not read requests, limits, and usage: ${error}`}
    >
      {notice && <p className="mb-1.5 break-words">{notice}</p>}
      {action && <div className="mb-1.5 flex flex-wrap gap-2">{action}</div>}
      {!error &&
        !usage &&
        (lost ? (
          <p className="text-muted-foreground">
            Not read, because this pod no longer exists.
          </p>
        ) : (
          // Not rendered while hidden, so that seconds during which nothing is read are not counted
          // as waiting time.
          live && <Loading label="Reading requests, limits, and usage…" />
        ))}
      {usage && (
        <>
          {usage.usageError && (
            <p className="mb-1.5 text-xs text-muted-foreground">
              Usage is not available: {usage.usageError}
            </p>
          )}
          <SectionTable
            label="Resources"
            columns={[
              {
                name: "Container",
                cell: (line) =>
                  line.sidecar ? `${line.name} (sidecar)` : line.name,
              },
              {
                name: "CPU",
                cell: (line) => (
                  <UsageGauge label={`CPU of ${line.name}`} cell={line.cpu} />
                ),
              },
              {
                name: "CPU requests",
                cell: (line) =>
                  given(line.name, "requests.cpu", line.cpuRequest),
              },
              {
                name: "CPU limits",
                cell: (line) => given(line.name, "limits.cpu", line.cpuLimit),
              },
              {
                name: "Memory",
                cell: (line) => (
                  <UsageGauge
                    label={`Memory of ${line.name}`}
                    cell={line.memory}
                  />
                ),
              },
              {
                name: "Memory requests",
                cell: (line) =>
                  given(line.name, "requests.memory", line.memoryRequest),
              },
              {
                name: "Memory limits",
                cell: (line) =>
                  given(line.name, "limits.memory", line.memoryLimit),
              },
            ]}
            rows={resourceLines(usage)}
            // Container and init container names do not overlap within a Pod.
            rowKey={(line) => line.name}
          />
        </>
      )}
      {gpu && <GpuLines {...gpu} />}
      {measures && (
        <>
          <ThrottlingLines throttling={measures.throttling} />
          {measures.disk && <DiskLines disk={measures.disk} />}
        </>
      )}
      {history && <UsageHistory {...history} />}
    </OverviewSection>
  )
}

// When the Node's kubelet last renewed the Lease. Elapsed time is counted up to the read (so that
// time without a re-read does not look like time the kubelet did not renew). While not re-reading
// automatically, add when it was read. Does not write a judgment on whether the Node is down.
function KubeletLease({
  read,
  renewTime,
  readAt,
  paused,
  error,
  lost,
  live,
}: Omit<NonNullable<DetailSections["lease"]>, "refresh">) {
  return (
    <OverviewSection
      id="lease"
      title="Kubelet lease"
      initiallyOpen
      error={error && `Could not read the kubelet lease: ${error}`}
    >
      {error ? null : !read && lost ? (
        <p className="text-muted-foreground">
          Not read, because this node no longer exists.
        </p>
      ) : !read ? (
        live && <Loading label="Reading the kubelet lease…" />
      ) : renewTime ? (
        <>
          <Elapsed at={renewTime} verb="Renewed" asOf={readAt ?? undefined} />
          {paused && readAt !== null && (
            <p className="text-muted-foreground">
              {asOfNote(dayTime(readAt, Date.now()))}
            </p>
          )}
        </>
      ) : (
        <p className="text-muted-foreground">The lease has no renew time.</p>
      )}
    </OverviewSection>
  )
}

function Taints({ taints }: { taints: OverviewTaint[] }) {
  return (
    <OverviewSection
      id="taints"
      title="Taints"
      summary={String(taints.length)}
      initiallyOpen
    >
      <SectionTable
        label="Taints"
        columns={[
          { name: "Key", cell: ({ key }) => key, wrap: "wide" },
          { name: "Value", cell: ({ value }) => value },
          { name: "Effect", cell: ({ effect }) => effect },
          // Many taints have no time added. If no taint has one, the column is not shown.
          ...(taints.some(({ added }) => added !== "")
            ? [
                {
                  name: "Added",
                  cell: ({ added }: OverviewTaint) => <Elapsed at={added} />,
                },
              ]
            : []),
        ]}
        rows={taints}
        // Only one taint with the same key and effect can be set on one Node.
        rowKey={({ key, effect }) => `${key}:${effect}`}
      />
    </OverviewSection>
  )
}

// Open from the start only when there is an abnormal row. Otherwise only the summary is shown.
function Conditions({
  conditions,
  conditionSummary: { text, abnormal },
}: Pick<ResourceOverview, "conditions" | "conditionSummary">) {
  // Argo CD Application conditions have no status or reason. Some conditions have no time (CRDs and
  // so on). Columns that no condition has are not shown.
  const has = (key: "status" | "reason" | "lastTransition") =>
    conditions.some((condition) => condition[key] !== "")
  return (
    <OverviewSection
      id="conditions"
      title="Conditions"
      summary={text}
      problem={abnormal ? text : undefined}
      initiallyOpen={abnormal}
    >
      <SectionTable
        label="Conditions"
        columns={[
          { name: "Type", cell: ({ type }: OverviewCondition) => type },
          ...(has("status")
            ? [
                {
                  name: "Status",
                  cell: ({ status }: OverviewCondition) => status,
                },
              ]
            : []),
          ...(has("reason")
            ? [
                {
                  name: "Reason",
                  cell: ({ reason }: OverviewCondition) => reason,
                },
              ]
            : []),
          ...(has("lastTransition")
            ? [
                {
                  name: "Last transition",
                  cell: ({ lastTransition }: OverviewCondition) => (
                    <Elapsed at={lastTransition} />
                  ),
                },
              ]
            : []),
          {
            name: "Message",
            cell: ({ message }: OverviewCondition) => message,
            wrap: "wide",
          },
        ]}
        rows={conditions}
        // An Argo CD Application can have several conditions of the same type.
        rowKey={(_, index) => String(index)}
      />
    </OverviewSection>
  )
}

// Overview of the detail pane. Shows information equivalent to kubectl describe. The section order
// is decided only here: notices, reason, the kind's main section, child Pods, Details, contents,
// relations, add-on products, records. To add a section, take the value from useDetailSections and
// add one line at that layer. At most 5 sections are open from the start for one kind.
export function ResourceOverviewPanel({
  overview,
  notices,
  openRelated,
  openPermissions,
  trouble,
  pods,
  sections,
  rolloutAction,
  podsActions,
  resourcesAction,
  storageActions,
  volumesActions,
  stuckActions,
  usedByActions,
  onOpenLogs,
  onOpenPodLogs,
  onFindLabel,
  onCopy,
  onAttach,
  onOpenUrl,
}: {
  overview: ResourceOverview
  // Notices shown at the top.
  notices: OverviewNotice[]
  openRelated: OpenRelated
  openPermissions: OpenPermissions
  // Reason it is not ready. null if not a Pod that is not ready.
  trouble: Omit<PodTroubleSectionProps, "onOpenLogs"> | null
  // Child Pods, or Pods placed on a Node (the table is shown in the Pods tab). null for kinds that
  // do not select Pods.
  pods: PodsTableProps | null
  // Section values read by hooks. null for kinds they do not apply to.
  sections: DetailSections
  // Actions placed in the Rollout section.
  rolloutAction?: ReactNode
  // Actions placed above the child Pod table.
  podsActions?: ReactNode
  // Actions placed in the Resources section.
  resourcesAction?: ReactNode
  // Actions placed in the Storage section.
  storageActions?: ReactNode
  // Actions placed in the Volumes section.
  volumesActions?: ReactNode
  // Actions placed in the Stuck on this node section.
  stuckActions?: ReactNode
  // Actions placed in the Used by section.
  usedByActions?: ReactNode
  // Opens the log of a finished run. previous is whether it is the run that ended just before
  // (Previous run).
  onOpenLogs: (container: string, previous: boolean) => void
  // Selects a child Pod and opens its log (Attempts rows).
  onOpenPodLogs: (pod: string, container: string, previous: boolean) => void
  // Selects the container added by Debug and opens Terminal.
  onAttach?: (container: string) => void
  // Searches all kinds for resources with the same label.
  onFindLabel?: (label: Label) => void
  // Copies a value to the clipboard.
  onCopy?: (text: string) => Promise<void>
  // Opens a URL value after confirming.
  onOpenUrl?: (url: string) => void
}) {
  const { workload } = sections
  return (
    <div className="flex flex-col gap-5 p-4">
      {/* Always render the container so that notices added by background re-reads are announced.
          While empty, cancel the list gap (gap-5). */}
      <div role="status" className="flex flex-col gap-5 empty:-mb-5">
        {notices.map(({ text, failed }) => (
          <p
            key={text}
            className={
              failed
                ? "break-words text-destructive"
                : "break-words text-muted-foreground"
            }
          >
            {text}
          </p>
        ))}
      </div>
      {/* For a Namespace being deleted, what remains comes first. */}
      {sections.remains && (
        <NamespaceRemainsSection
          {...sections.remains}
          openRelated={openRelated}
        />
      )}
      {/* Reason. */}
      {trouble && (
        <PodTroubleSection
          {...trouble}
          onOpenLogs={onOpenLogs}
          openRelated={openRelated}
        />
      )}
      {workload?.trouble && (
        <WorkloadTroubleSection
          {...workload.trouble}
          openRelated={openRelated}
        />
      )}
      {sections.comparison && (
        <NodeComparisonSection
          {...sections.comparison}
          openRelated={openRelated}
        />
      )}
      {/* The kind's main section. */}
      {workload?.rollout && (
        <RolloutSection
          {...workload.rollout}
          hasTrouble={workload.trouble !== null}
          podsError={pods?.error ?? ""}
          action={rolloutAction}
        />
      )}
      {sections.argoRollout && (
        <RolloutStepsSection
          rollout={sections.argoRollout.steps}
          podsError={pods?.error ?? ""}
          namespace={sections.argoRollout.namespace}
          openRelated={openRelated}
        />
      )}
      {sections.argoRollout?.analysis && (
        <AnalysisRunsSection
          {...sections.argoRollout.analysis}
          namespace={sections.argoRollout.namespace}
          openRelated={openRelated}
        />
      )}
      {sections.daemonNodes && (
        <DaemonNodesSection
          {...sections.daemonNodes}
          podsError={pods?.error ?? ""}
          openRelated={openRelated}
        />
      )}
      {sections.allocation && (
        <AllocationSection
          {...sections.allocation}
          podsError={pods?.error ?? ""}
        />
      )}
      {sections.autoscaling && (
        <AutoscalingSection
          {...sections.autoscaling}
          openRelated={openRelated}
        />
      )}
      {sections.roomToGrow && <RoomToGrowSection {...sections.roomToGrow} />}
      {sections.quotaUse && <QuotaUseSection {...sections.quotaUse} />}
      {sections.stuck && (
        <NodeStuckSection
          {...sections.stuck}
          actions={stuckActions}
          openRelated={openRelated}
        />
      )}
      {sections.service && (
        <EndpointsSection
          {...sections.service.endpoints}
          openRelated={openRelated}
        />
      )}
      {sections.service?.workloads && (
        <ServiceWorkloadsSection
          {...sections.service.workloads}
          openRelated={openRelated}
        />
      )}
      {sections.routes && (
        <RoutesSection {...sections.routes} openRelated={openRelated} />
      )}
      {sections.gateway?.parents && (
        <ParentsSection
          {...sections.gateway.parents}
          trace={sections.gateway.trace}
          test={sections.gateway.test}
          openRelated={openRelated}
        />
      )}
      {sections.gateway?.listeners && (
        <ListenersSection
          {...sections.gateway.listeners}
          openRelated={openRelated}
        />
      )}
      {sections.storage && (
        <StorageSection
          {...sections.storage}
          actions={
            <>
              {storageActions}
              {sections.measures && (
                <ClaimPodSelect usage={sections.measures.usage} />
              )}
            </>
          }
          usage={
            sections.measures && (
              <ClaimUsageLines usage={sections.measures.usage} />
            )
          }
          openRelated={openRelated}
        />
      )}
      {sections.schedule && (
        <ScheduleSection {...sections.schedule} openRelated={openRelated} />
      )}
      {sections.issuance && (
        <IssuanceSection {...sections.issuance} openRelated={openRelated} />
      )}
      {sections.flux && (
        <FluxSection {...sections.flux} openRelated={openRelated} />
      )}
      {sections.scrapePath && (
        <ScrapePathSection {...sections.scrapePath} openRelated={openRelated} />
      )}
      {/* If recreated with the same name, also close the row being edited and mask again. */}
      {sections.data && (
        <DataSection
          key={sections.data.uid}
          {...sections.data}
          onCopy={onCopy}
        />
      )}
      {sections.certificates && (
        <CertificateSection
          {...sections.certificates}
          openRelated={openRelated}
        />
      )}
      {overview.sections.map((section) => (
        <KindSection
          key={section.title}
          {...section}
          openRelated={openRelated}
          onOpenUrl={onOpenUrl}
          onCopy={onCopy}
        />
      ))}
      {sections.crdVersions && (
        <CrdVersionsSection
          {...sections.crdVersions}
          openRelated={openRelated}
        />
      )}
      {sections.webhooks && (
        <WebhooksSection {...sections.webhooks} openRelated={openRelated} />
      )}
      {sections.rules && <RulesSection {...sections.rules} />}
      {sections.boundTo && (
        <BoundToSection
          {...sections.boundTo}
          openRelated={openRelated}
          openPermissions={openPermissions}
        />
      )}
      {sections.subjects && (
        <SubjectsSection
          {...sections.subjects}
          openRelated={openRelated}
          openPermissions={openPermissions}
        />
      )}
      {sections.lease && <KubeletLease {...sections.lease} />}
      {overview.taints.length > 0 && <Taints taints={overview.taints} />}
      {/* For Jobs and the like, show runs instead of the child Pod table. The Kueue wait comes
          right after. */}
      {sections.attempts && pods && (
        <AttemptsSection
          attempts={sections.attempts.attempts}
          error={pods.error}
          onRetry={pods.onRetry}
          openRelated={openRelated}
          onOpenLogs={onOpenPodLogs}
        />
      )}
      {sections.queue?.shown && <QueueSection {...sections.queue.shown} />}
      {/* Child Pods. */}
      {pods && workload && !sections.attempts && (
        <PodsTable
          {...pods}
          workload={workload.pods}
          replicas={sections.replicas}
          actions={podsActions}
          openRelated={openRelated}
          zones={sections.zones?.line}
          title={workload.podsTitle}
        />
      )}
      <Details
        fields={withCleanup(
          withCloudIdentity(
            withNewestPod(
              withLeader(
                withManagedBy(overview.fields, sections.managedBy),
                sections.leader,
              ),
              sections.newestPod,
            ),
            sections.serviceAccount,
          ),
          sections.cleanup,
        )}
        openRelated={openRelated}
        onCopy={onCopy}
      />
      {/* Contents. */}
      {sections.resources && (
        <Resources
          {...sections.resources}
          action={resourcesAction}
          measures={sections.measures}
          gpu={sections.gpu}
          history={sections.history}
        />
      )}
      {sections.startup && <StartupSection {...sections.startup} />}
      {overview.containers.length > 0 && (
        <ContainersSection
          containers={overview.containers}
          facts={sections.containerFacts.facts}
          onOpenLogs={onOpenLogs}
          onCopy={onCopy}
          onAttach={onAttach}
        />
      )}
      {/* Relations. */}
      {sections.applied && (
        <AppliedSection {...sections.applied} openRelated={openRelated} />
      )}
      {sections.references && (
        <ReferencesSection
          {...sections.references.references}
          openRelated={openRelated}
        />
      )}
      {sections.usedBy && (
        <UsedBySection
          {...sections.usedBy}
          actions={usedByActions}
          openRelated={openRelated}
        />
      )}
      {sections.references?.environment && (
        <EnvironmentSection {...sections.references.environment} />
      )}
      {sections.volumes && (
        <VolumesSection
          {...sections.volumes}
          actions={volumesActions}
          usage={
            sections.measures && (
              <ClaimUsageLines usage={sections.measures.usage} />
            )
          }
          openRelated={openRelated}
        />
      )}
      {sections.security && (
        <SecuritySection
          {...sections.security}
          openRelated={openRelated}
          openPermissions={openPermissions}
        />
      )}
      {/* Add-on products. */}
      {sections.reports && <ReportsSection {...sections.reports} />}
      {sections.backups && (
        <BackupsSection {...sections.backups} openRelated={openRelated} />
      )}
      {/* Records. */}
      {overview.conditions.length > 0 && <Conditions {...overview} />}
      {sections.templateDiff && (
        <TemplateDiffSection {...sections.templateDiff} />
      )}
      {sections.fieldManagers && (
        <FieldManagersSection {...sections.fieldManagers} />
      )}
      <Pairs
        id="labels"
        title="Labels"
        fields={overview.labels}
        actionOf={
          onFindLabel &&
          (({ label: key, value }) => (
            <FindLabelButton label={{ key, value }} onFind={onFindLabel} />
          ))
        }
      />
      <Pairs
        id="annotations"
        title="Annotations"
        fields={overview.annotations}
        onOpenUrl={onOpenUrl}
      />
    </div>
  )
}
