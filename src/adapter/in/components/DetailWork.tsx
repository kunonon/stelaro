import type { ComponentProps } from "react"
import { PermissionsView } from "@/adapter/in/components/rbac/PermissionsView"
import { CopyWork } from "@/adapter/in/components/works/CopyWork"
import { DebugWork } from "@/adapter/in/components/works/DebugWork"
import { DrainWork } from "@/adapter/in/components/works/DrainWork"
import { EvidenceWork } from "@/adapter/in/components/works/EvidenceWork"
import { ForbiddenWork } from "@/adapter/in/components/works/ForbiddenWork"
import { IsolateWork } from "@/adapter/in/components/works/IsolateWork"
import { LogWorkloadsWork } from "@/adapter/in/components/works/LogWorkloadsWork"
import { ResizeWork } from "@/adapter/in/components/works/ResizeWork"
import { RestartUsersWork } from "@/adapter/in/components/works/RestartUsersWork"
import { RollbackWork } from "@/adapter/in/components/works/RollbackWork"
import { RouteTestWork } from "@/adapter/in/components/works/RouteTestWork"
import { RunLocallyWork } from "@/adapter/in/components/works/RunLocallyWork"
import { RunWork } from "@/adapter/in/components/works/RunWork"
import { SnapshotWork } from "@/adapter/in/components/works/SnapshotWork"
import { SummaryWork } from "@/adapter/in/components/works/SummaryWork"
import { TraceWork } from "@/adapter/in/components/works/TraceWork"
import { TrialWork } from "@/adapter/in/components/works/TrialWork"
import type { DetailWorks } from "@/adapter/in/hooks/useDetailWorks"
import type { ColorScheme } from "@/domain/settings"

// Content of the open work screen. To add one, add a line per id that renders
// components/works/<topic>Work.tsx.
export function DetailWork({
  id,
  works,
  busy,
  colorScheme,
  debugDenied,
  rollbackDenied,
  forwardDenied,
  trial,
  drainDenied,
  onAskAccess,
  restartDenied,
  onCopy,
}: {
  id: string
  works: DetailWorks
  // Reason changes cannot be sent from this screen because a header action is sending one. null if
  // they can.
  busy: string | null
  colorScheme: ColorScheme
  // Reason on the Debug screen when permission is known to be missing.
  debugDenied: ComponentProps<typeof DebugWork>["denied"]
  // Reason when permission to roll back to a previous revision is known to be missing. The diff is
  // still shown.
  rollbackDenied: string | null
  // Reason when permission to forward to Pods is known to be missing.
  forwardDenied: string | null
  // Values held by App for the screen that tries a template.
  trial: Omit<ComponentProps<typeof TrialWork>, "work">
  // Reason when permission to drain the Node is known to be missing. The check result is still
  // shown.
  drainDenied: string | null
  // Ask about permissions again. Called together with the re-read button.
  onAskAccess: () => void
  // Reason when permission to restart consumer workloads is known to be missing. Differs per kind.
  restartDenied: ComponentProps<typeof RestartUsersWork>["denied"]
  onCopy: (text: string) => Promise<void>
}) {
  const {
    copy,
    permissions,
    snapshot,
    logWorkloads,
    rollback,
    restartUsers,
    resize,
    isolate,
    summary,
    evidence,
    forbidden,
    debug,
    runLocally,
    trial: trialWork,
    run,
    drain,
    trace,
    routeTest,
  } = works
  return (
    <>
      {id === "copy" && copy && <CopyWork work={copy} />}
      {id === "permissions" && permissions && (
        <PermissionsView {...permissions} onRefresh={permissions.refresh} />
      )}
      {id === "snapshot" && snapshot && <SnapshotWork work={snapshot} />}
      {id === "logWorkloads" && logWorkloads && (
        <LogWorkloadsWork {...logWorkloads} />
      )}
      {id === "resize" && resize && <ResizeWork work={resize} busy={busy} />}
      {id === "isolate" && isolate && (
        <IsolateWork work={isolate} busy={busy} />
      )}
      {id === "rollback" && rollback?.preview && (
        <RollbackWork
          {...rollback.preview}
          onReadAgain={() => {
            onAskAccess()
            rollback.preview?.onReadAgain()
          }}
          busy={busy ?? rollbackDenied}
          colorScheme={colorScheme}
        />
      )}
      {id === "restartUsers" && restartUsers && (
        <RestartUsersWork
          work={restartUsers}
          busy={busy}
          denied={restartDenied}
        />
      )}
      {id === "summary" && <SummaryWork {...summary} />}
      {id === "forbidden" && forbidden && (
        <ForbiddenWork {...forbidden} onCopy={onCopy} />
      )}
      {id === "evidence" && evidence && <EvidenceWork {...evidence} />}
      {id === "drain" && drain && (
        <DrainWork
          work={{
            ...drain,
            onReadAgain: () => {
              onAskAccess()
              drain.onReadAgain()
            },
          }}
          busy={busy}
          denied={drainDenied}
        />
      )}
      {id === "debug" && debug && (
        <DebugWork work={debug} denied={debugDenied} />
      )}
      {id === "runLocally" && runLocally && (
        <RunLocallyWork
          work={runLocally}
          denied={forwardDenied}
          onCopy={onCopy}
        />
      )}
      {id === "trial" && trialWork && <TrialWork work={trialWork} {...trial} />}
      {id === "run" && run && <RunWork work={run} />}
      {id === "trace" && trace && <TraceWork work={trace} />}
      {id === "routeTest" && routeTest && <RouteTestWork work={routeTest} />}
    </>
  )
}
