import type { ChangeQueue } from "@/adapter/in/hooks/useChangeQueue"
import { type CopyTabs, useCopyWork } from "@/adapter/in/hooks/useCopyWork"
import { type DebugInput, useDebugWork } from "@/adapter/in/hooks/useDebugWork"
import type { DetailResult } from "@/adapter/in/hooks/useDetailActions"
import type { DetailLogs } from "@/adapter/in/hooks/useDetailLogs"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useDrainWork } from "@/adapter/in/hooks/useDrainWork"
import type { Evidence } from "@/adapter/in/hooks/useEvidence"
import { useEvidenceWork } from "@/adapter/in/hooks/useEvidenceWork"
import { useForbiddenWork } from "@/adapter/in/hooks/useForbiddenWork"
import { useIsolateWork } from "@/adapter/in/hooks/useIsolateWork"
import { useLogWorkloadsWork } from "@/adapter/in/hooks/useLogWorkloadsWork"
import type { ManagedBySection } from "@/adapter/in/hooks/useManagedBy"
import type { NodeDrain } from "@/adapter/in/hooks/useNodeDrain"
import type { PortForwards } from "@/adapter/in/hooks/usePortForwards"
import { usePermissionsWork } from "@/adapter/in/hooks/useRbac"
import { useResizeWork } from "@/adapter/in/hooks/useResizeWork"
import { useRestartUsersWork } from "@/adapter/in/hooks/useRestartUsersWork"
import { useRollbackWork } from "@/adapter/in/hooks/useRollbackWork"
import { useRouteTestWork } from "@/adapter/in/hooks/useRouteTestWork"
import { useRunLocallyWork } from "@/adapter/in/hooks/useRunLocallyWork"
import { useRunWork } from "@/adapter/in/hooks/useRunWork"
import { useSnapshotWork } from "@/adapter/in/hooks/useSnapshotWork"
import type { StorageValue } from "@/adapter/in/hooks/useStorage"
import { useSummaryWork } from "@/adapter/in/hooks/useSummaryWork"
import { useTraceWork } from "@/adapter/in/hooks/useTraceWork"
import { type TrialInput, useTrialWork } from "@/adapter/in/hooks/useTrialWork"
import type { UsedBySection } from "@/adapter/in/hooks/useUsedBy"
import type { SummarySource } from "@/domain/summary"
import type { WorkloadPods } from "@/domain/workload-pods"

// Of the work screen values, those the surrounding frame uses
export interface DetailWorkFrame {
  // Screen name
  title: string
  // Whether there is unsent input. If so, ask before leaving.
  dirty: boolean
  // Discards input when leaving the screen
  discard: () => void
  // Progress and result of a change sent from this screen. Shown on the line below the heading even
  // after closing the screen.
  result?: DetailResult | null
  // Text of what is lost by leaving this resource while a change is being sent. null if not
  // sending.
  // Meanwhile, the change operations in the heading are disabled.
  pending?: string | null
  // Text of work that stops when leaving the screen. null if nothing stops.
  stops?: string | null
}

export interface DetailWorkContext extends DetailContext {
  // Tabs selectable as the destination of a copy
  copy: CopyTabs
  // Whether the YAML tab masks Secret values
  hidden: boolean
  // Whether the YAML tab has unsaved edits
  unsaved: boolean
  // The connection target's name. Shown in questions confirming a change.
  connectionName: string
  // Closes the work screen without asking
  closeWork: () => void
  // Opens a work screen. prepare sets the values the screen uses, after it is decided that leaving
  // is OK.
  openWork: (id: string, prepare?: () => void) => void
  managedBy: ManagedBySection | null
  // A change was sent from the work screen. Shows that screen's result on the line below the
  // heading.
  onSent: (id: string) => void
  // This resource was changed. Re-read the object and the screens shown.
  onChanged: () => void
  // The latest object of this resource read while watching the change
  onRead: (object: unknown) => void
  logs: DetailLogs
  // The connection target. Written in copied documents and exported files.
  source: SummarySource
  // Turns an API time into a string in the machine's time zone with the offset
  localTime: (value: string) => string
  copyText: (text: string) => Promise<void>
  evidence: Evidence
  // Forbidden text passed from logs. null if not open.
  forbidden: { text: string } | null
  // Values of the PersistentVolumeClaim Storage section. null for other kinds.
  storage: StorageValue | null
  // What uses this ConfigMap or Secret. null for other kinds.
  usedBy: UsedBySection | null
  // The sequential change process. The cluster tab holds only one, and it continues after closing
  // the pane.
  changeQueue: ChangeQueue
  debug: DebugInput
  portForwards: PortForwards
  trial: TrialInput
  // Owned Pods. null if not read or for inapplicable kinds.
  workload:
    | (Pick<WorkloadPods, "pods" | "others"> & { checking: boolean })
    | null
  // Why the owned Pod list could not be read. Empty if read.
  podsError: string
  // Ends when reading finishes or fails
  reloadPods: () => Promise<void>
  // Re-reads the revision list that decides owned Pods' owners
  reloadOwners: () => void
  nodeDrain: NodeDrain
}

// Work screen values. Operations with 2 or more inputs, or that show content before starting, are
// not asked in the bar but done by swapping the pane content.
// To add one, make a hook in hooks/use<Topic>Work.ts and add one line here and one rendering line
// in components/DetailWork.tsx, and call openWork from the operation hook. Return null for
// inapplicable kinds.
// No repeated reads (read only on open and on press).
export function useDetailWorks(context: DetailWorkContext) {
  const { open, logs, source, forbidden } = context
  return {
    copy: useCopyWork(context),
    permissions: usePermissionsWork(context),
    summary: useSummaryWork(context, open === "summary"),
    evidence: useEvidenceWork(context),
    forbidden: useForbiddenWork(
      context,
      source.server,
      open === "forbidden" ? forbidden : null,
    ),
    snapshot: useSnapshotWork(context),
    logWorkloads: useLogWorkloadsWork(context, logs, open === "logWorkloads"),
    rollback: useRollbackWork(context),
    resize: useResizeWork(context),
    isolate: useIsolateWork(context),
    drain: useDrainWork(context),
    restartUsers: useRestartUsersWork(context, open === "restartUsers"),
    debug: useDebugWork(context, open === "debug"),
    runLocally: useRunLocallyWork(context, open === "runLocally"),
    trial: useTrialWork(context, open === "trial"),
    run: useRunWork(context),
    trace: useTraceWork(context),
    routeTest: useRouteTestWork(context),
  } satisfies Record<string, DetailWorkFrame | null>
}

export type DetailWorks = ReturnType<typeof useDetailWorks>
