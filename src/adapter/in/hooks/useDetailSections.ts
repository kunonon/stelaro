import { useEffect, useMemo, useRef } from "react"
import { useAppliedPolicies } from "@/adapter/in/hooks/useAppliedPolicies"
import { useAppMetrics } from "@/adapter/in/hooks/useAppMetrics"
import { useArgoRollout } from "@/adapter/in/hooks/useArgoRollout"
import { useAutoscaling } from "@/adapter/in/hooks/useAutoscaling"
import { useBackups } from "@/adapter/in/hooks/useBackups"
import { useCertificates } from "@/adapter/in/hooks/useCertificates"
import { useCrdVersions } from "@/adapter/in/hooks/useCrdVersions"
import { useCronJobRuns } from "@/adapter/in/hooks/useCronJobRuns"
import { useDaemonNodes } from "@/adapter/in/hooks/useDaemonNodes"
import {
  type DetailDraft,
  useDataEntries,
} from "@/adapter/in/hooks/useDataEntries"
import { useFluxChain } from "@/adapter/in/hooks/useFluxChain"
import { useGatewayStatus } from "@/adapter/in/hooks/useGatewayStatus"
import { useGpuUsage } from "@/adapter/in/hooks/useGpuUsage"
import { useIngressRoutes } from "@/adapter/in/hooks/useIngressRoutes"
import { useIssuance } from "@/adapter/in/hooks/useIssuance"
import { useJobAttempts } from "@/adapter/in/hooks/useJobAttempts"
import { useJobCleanup } from "@/adapter/in/hooks/useJobCleanup"
import { useKueueQueue } from "@/adapter/in/hooks/useKueueQueue"
import { useLeader } from "@/adapter/in/hooks/useLeader"
import {
  type KindListState,
  useManagedBy,
} from "@/adapter/in/hooks/useManagedBy"
import { useMeasures } from "@/adapter/in/hooks/useMeasures"
import { useNamespaceRemains } from "@/adapter/in/hooks/useNamespaceRemains"
import { useNewestPod } from "@/adapter/in/hooks/useNewestPod"
import { useNodeAllocation } from "@/adapter/in/hooks/useNodeAllocation"
import { useNodeComparison } from "@/adapter/in/hooks/useNodeComparison"
import { useNodeLease } from "@/adapter/in/hooks/useNodeLease"
import { useNodeStuck } from "@/adapter/in/hooks/useNodeStuck"
import { useWorkloadZones } from "@/adapter/in/hooks/useNodeZones"
import { useContainerFacts, useStartup } from "@/adapter/in/hooks/usePodFacts"
import { usePodResourceUsage } from "@/adapter/in/hooks/usePodResourceUsage"
import { usePodVolumes } from "@/adapter/in/hooks/usePodVolumes"
import { useQuotaUse } from "@/adapter/in/hooks/useQuotaUse"
import {
  useBoundTo,
  usePermissions,
  useSecretAccess,
} from "@/adapter/in/hooks/useRbac"
import { useRecentWrites } from "@/adapter/in/hooks/useRecentWrites"
import { useReferences } from "@/adapter/in/hooks/useReferences"
import { useRelated } from "@/adapter/in/hooks/useRelated"
import { useReplicas } from "@/adapter/in/hooks/useReplicas"
import { useReports } from "@/adapter/in/hooks/useReports"
import { useRoomToGrow } from "@/adapter/in/hooks/useRoomToGrow"
import type { RouteTestStart } from "@/adapter/in/hooks/useRouteTestWork"
import { useScheduleSection } from "@/adapter/in/hooks/useScheduleSection"
import { useScrapePath } from "@/adapter/in/hooks/useScrapePath"
import { useServiceAccount } from "@/adapter/in/hooks/useServiceAccount"
import { useServiceEndpoints } from "@/adapter/in/hooks/useServiceEndpoints"
import { useStorage } from "@/adapter/in/hooks/useStorage"
import { useTemplateDiff } from "@/adapter/in/hooks/useTemplateDiff"
import type { Tool } from "@/adapter/in/hooks/useToolPane"
import { useUsageHistory } from "@/adapter/in/hooks/useUsageHistory"
import { useUsedBy } from "@/adapter/in/hooks/useUsedBy"
import { useWebhooks } from "@/adapter/in/hooks/useWebhooks"
import { useWorkload } from "@/adapter/in/hooks/useWorkload"
import { useWorkloadEvents } from "@/adapter/in/hooks/useWorkloadEvents"
import { record } from "@/domain/json"
import { hasLastApplied } from "@/domain/last-applied"
import { fieldManagersOf } from "@/domain/managed-fields"
import { isSecretKind } from "@/domain/manifest"
import { resizeHeading, resizeNotice, resizeState } from "@/domain/pod-resize"
import { podSecurityOf } from "@/domain/pod-security"
import { bindingOf, type RbacSubject, rulesOf } from "@/domain/rbac"
import {
  CLUSTER_ROLE_BINDING_KIND,
  CLUSTER_ROLE_KIND,
  isSameKind,
  NODE_KIND,
  POD_KIND,
  type RelatedRef,
  type ResourceKind,
  type ResourceRef,
  type ResourceTable,
  ROLE_BINDING_KIND,
  ROLE_KIND,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// Detail pane tabs. The order and UI names are decided in components/detail-tabs.ts.
export type DetailTab =
  | "overview"
  | "runs"
  | "pods"
  | "permissions"
  | "access"
  | "writes"
  | "events"
  | "logs"
  | "metrics"
  | "terminal"
  | "ports"
  | "files"
  | "revisions"
  | "related"
  | "yaml"

// Returns a function that opens a related resource. Returns null for targets that cannot be opened
// (kind not found in the cluster and so on).
// tab is the tab shown first at the destination. Overview if omitted.
export type OpenRelated = (
  related: RelatedRef,
  tab?: DetailTab,
) => (() => void) | null

// Returns a function that opens an RBAC subject's permissions. A ServiceAccount opens its
// Permissions tab; others open a work screen.
export type OpenPermissions = (subject: RbacSubject) => (() => void) | null

// What the hooks of detail pane sections, operations and work screens receive in common
export interface DetailContext {
  api: ClusterApi
  connectionId: string
  target: ResourceRef
  // Kinds in the cluster
  kinds: readonly ResourceKind[]
  // Whether that list was read. Checked before regarding a kind not found as not installed.
  kindList: KindListState
  // null until loaded
  object: unknown
  // When the object was last read (UNIX milliseconds)
  readAt?: number | null
  // The YAML tab draft. The Data table reads and writes the same one.
  draft: DetailDraft
  // Owned Pods (for a Node, the Pods placed on it). Sections use this instead of reading their own.
  podTable: ResourceTable | null
  // Why it could not be read. Empty if read or while reading.
  podsError: string
  events: ResourceTable | null
  // Whether the overview is on screen. Repeated reads run only during this.
  live: boolean
  // Whether it is gone or was recreated as something else. Also stops reads continued outside the
  // overview (Logs).
  lost: boolean
  // Whether the reflection of a saved change is being watched. Whatever tab is shown, read what is
  // needed to decide why it is not progressing.
  watching?: boolean
  // Whether the YAML tab is on screen
  yamlLive: boolean
  // The selected tab, and whether the pane's tab content is on screen (false under hidden cluster
  // tabs and work screens)
  tab: DetailTab
  visible: boolean
  // Whether a change was ever asked via the heading or a section. Read to show the managing tool's
  // caution in the question.
  asked: boolean
  // Name of the open work screen. null if none.
  open: string | null
  // Whether the cluster tab is selected. Used as a read condition for work screens.
  active: boolean
  // Number of successful reconnects. If it advanced, re-read, including reads stopped by persistent
  // failures.
  reconnects: number
  // Reads rejected for lack of permission, with reasons. The cluster tab holds them, so opening
  // another resource does not resend the same request.
  refusals: Map<string, string>
  readOnly: boolean
  // Whether the section is open. Not read if closed. initiallyOpen must be the same value passed to
  // the section component (OverviewSection).
  isOpen: (id: string, initiallyOpen?: boolean) => boolean
  openRelated: OpenRelated
  // The subject shown on the "Permissions of …" work screen. null if not open.
  permissionsOf: RbacSubject | null
  openPermissions: OpenPermissions
  // The route tried on the "Test route" work screen. null if not open.
  routeTest: RouteTestStart | null
  openRouteTest: (start: RouteTestStart) => void
  openTab: (tab: DetailTab) => void
  // Closes the pane, moves to the map and shows this resource
  showOnMap: () => void
  // Shortens a failure reason if it is the one shown on the connection row. Reasons shown in
  // sections go through this.
  brief: (reason: string) => string
  // Opens this tab's add-resource pane
  openTool: (tool: Tool) => void
  // Things created in this tab. When it grows, the section listing created things re-reads its
  // list.
  created: readonly CreatedEntry[]
}

export interface CreatedEntry {
  // null for kinds that cannot be opened
  target: ResourceRef | null
  // Name of the VolumeSnapshot the PersistentVolumeClaim was restored from. Empty if not one.
  snapshot: string
}

// Overview section values. To add a section, make a hook in hooks/use<Topic>.ts and add one line
// here.
// ResourceOverviewPanel decides the order. Hooks are not called conditionally; they return null for
// inapplicable kinds.
// If a value has refresh, the detail pane's Refresh re-reads it too.
export function useDetailSections(context: DetailContext) {
  const workload = useWorkload(context)
  const usedBy = useUsedBy(context)
  const serviceAccount = useServiceAccount(context)
  return {
    resources: usePodResources(context),
    history: useUsageHistory(context),
    gpu: useGpuUsage(context),
    appMetrics: useAppMetrics(context),
    lease: useKubeletLease(context),
    managedBy: useManagedBy(context),
    fieldManagers: useFieldManagers(context),
    workload,
    replicas: useReplicas(context, workload),
    argoRollout: useArgoRollout(context, workload),
    events: useWorkloadEvents(context),
    service: useServiceEndpoints(context),
    autoscaling: useAutoscaling(context),
    roomToGrow: useRoomToGrow(context),
    quotaUse: useQuotaUse(context),
    routes: useIngressRoutes(context),
    gateway: useGatewayStatus(context),
    applied: useAppliedPolicies(context),
    references: useReferences(context, workload),
    usedBy,
    storage: useStorage(context, usedBy),
    volumes: usePodVolumes(context),
    measures: useMeasures(context, usedBy),
    rules: useRules(context),
    boundTo: useBoundTo(context),
    permissions: usePermissions(context),
    access: useSecretAccess(context, usedBy),
    subjects: useSubjects(context),
    security: usePodSecurity(context),
    leader: useLeader(context),
    attempts: useJobAttempts(context),
    queue: useKueueQueue(context),
    cleanup: useJobCleanup(context),
    runs: useCronJobRuns(context),
    schedule: useScheduleSection(context),
    zones: useWorkloadZones(
      context,
      workload,
      context.podTable?.truncated ?? false,
    ),
    newestPod: useNewestPod(context, workload),
    serviceAccount,
    startup: useStartup(context),
    containerFacts: useContainerFacts(context),
    templateDiff: useTemplateDiff(context, serviceAccount?.account ?? null),
    allocation: useNodeAllocation(context),
    stuck: useNodeStuck(context),
    comparison: useNodeComparison(context),
    daemonNodes: useDaemonNodes(context, workload),
    remains: useNamespaceRemains(context),
    writes: useRecentWrites(context),
    issuance: useIssuance(context),
    flux: useFluxChain(context),
    scrapePath: useScrapePath(context),
    backups: useBackups(context),
    reports: useReports(context, workload),
    data: useDataEntries(context),
    certificates: useCertificates(context),
    related: useRelated(context),
    crdVersions: useCrdVersions(context),
    webhooks: useWebhooks(context),
  }
}

export type DetailSections = ReturnType<typeof useDetailSections>

// After the resource is gone, reading stops and hook values return to empty. Like other overview
// sections, keep the last read value.
// read is whether value is a read value (including why it could not be read).
function useLastRead<T>(value: T, read: boolean, lost: boolean): T {
  const last = useRef(value)
  useEffect(() => {
    if (read && !lost) last.current = value
  })
  return lost ? last.current : value
}

// Pod requests, limits and usage. Automatic re-reading of usage stops on a persistent failure.
function usePodResources({
  api,
  connectionId,
  target,
  object,
  live,
  lost,
  reconnects,
  isOpen,
  brief,
}: DetailContext) {
  const isPod = isSameKind(target.kind, POD_KIND)
  const usage = usePodResourceUsage(
    api,
    connectionId,
    target.namespace,
    target.name,
    live && isPod && isOpen("resources", true),
    reconnects,
  )
  // When the spec changes, re-read the table's requests and limits too without waiting for the next
  // interval
  const { generation } = record(record(object).metadata)
  const seen = useRef(generation)
  const { refresh } = usage
  useEffect(() => {
    if (seen.current !== undefined && seen.current !== generation) refresh()
    seen.current = generation
  }, [generation, refresh])
  // A Resize that has not progressed, and containers where values different from the spec are in
  // effect. Includes those changed by other tools.
  const resize = useMemo(
    () => ({
      ...resizeHeading(object),
      notice: resizeNotice(object),
      inUse: resizeState(object).inUse,
    }),
    [object],
  )
  const shown = useLastRead(
    usage,
    usage.usage !== null || usage.error !== "",
    lost,
  )
  return isPod
    ? { ...shown, ...resize, error: brief(shown.error), lost, live }
    : null
}

// The time the kubelet last renewed the Lease
function useKubeletLease({
  api,
  connectionId,
  target,
  live,
  lost,
  reconnects,
  isOpen,
  brief,
}: DetailContext) {
  const isNode = isSameKind(target.kind, NODE_KIND)
  const lease = useNodeLease(
    api,
    connectionId,
    target.name,
    live && isNode && isOpen("lease", true),
    reconnects,
  )
  const shown = useLastRead(lease, lease.read || lease.error !== "", lost)
  return isNode
    ? {
        ...shown,
        live,
        error: brief(shown.error),
        // No more re-reading, so state when the value is from
        paused: shown.paused || lost,
        lost,
      }
    : null
}

// Field writers and the differences from the last applied version. Decided only from the already
// read object; sends no requests.
function useFieldManagers({ object, target }: DetailContext) {
  return useMemo(() => {
    const managers = fieldManagersOf(object)
    return managers.length > 0 || hasLastApplied(object)
      ? {
          managers,
          object,
          secret: isSecretKind(target.kind),
          refresh: undefined,
        }
      : null
  }, [object, target.kind])
}

// Rules of a Role and ClusterRole. Decided from the object alone.
function useRules({ object, target: { kind } }: DetailContext) {
  return useMemo(() => {
    const rules =
      isSameKind(kind, ROLE_KIND) || isSameKind(kind, CLUSTER_ROLE_KIND)
        ? rulesOf(object)
        : []
    return rules.length > 0 ? { rules, refresh: undefined } : null
  }, [object, kind])
}

// Which Role a RoleBinding and ClusterRoleBinding give to whom. Decided from the object alone.
function useSubjects({ object, target: { kind } }: DetailContext) {
  return useMemo(
    () =>
      object !== null &&
      (isSameKind(kind, ROLE_BINDING_KIND) ||
        isSameKind(kind, CLUSTER_ROLE_BINDING_KIND))
        ? { binding: bindingOf(object), refresh: undefined }
        : null,
    [object, kind],
  )
}

// Privileges and mounts given to a Pod. Decided from the object alone; sends no requests.
function usePodSecurity({
  object,
  target: { kind, namespace },
  showOnMap,
}: DetailContext) {
  const security = useMemo(
    () => (isSameKind(kind, POD_KIND) ? podSecurityOf(object) : null),
    [object, kind],
  )
  return security && namespace
    ? { security, namespace, showOnMap, refresh: undefined }
    : null
}
