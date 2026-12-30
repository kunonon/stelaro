import type {
  DetailAction,
  DetailActionContext,
  DetailResult,
} from "@/adapter/in/hooks/useDetailActions"
import type { Evidence } from "@/adapter/in/hooks/useEvidence"
import { formatBytes } from "@/domain/format"
import { plural } from "@/domain/plural"

export const SUMMARY = "summary"
export const EVIDENCE = "evidence"

// Operations that record an investigation: opens the screen for copying the summary and the screen
// for exporting investigation notes
export function recordActions({
  object,
  evidence,
  openWork,
  workId,
}: DetailActionContext): DetailAction[] {
  const base = {
    group: "keep" as const,
    primary: false,
    changes: false,
    disabled: object === null ? "This resource has not been read yet" : null,
  }
  return [
    {
      ...base,
      id: SUMMARY,
      label: "Copy summary…",
      select: () => openWork("summary"),
    },
    ...(evidence.offered
      ? [
          {
            ...base,
            id: EVIDENCE,
            label: "Save evidence…",
            select: () => openWork(EVIDENCE),
            // While the work screen is open, the same thing is shown inside it
            result: workId === EVIDENCE ? null : evidenceResult(evidence),
          },
        ]
      : []),
  ]
}

function evidenceResult(evidence: Evidence): DetailResult | null {
  if (evidence.dismissed) return null
  const onDismiss = evidence.dismiss
  const { status, bytes, logs, path, failures, error } = evidence
  switch (status) {
    case "running":
      return {
        tone: "progress",
        text: logs ? "Saving evidence…" : "Collecting evidence…",
        progress: [
          logs?.total ? `${logs.done} of ${plural(logs.total, "log")}` : "",
          bytes > 0 ? formatBytes(bytes) : "",
        ]
          .filter(Boolean)
          .join(", "),
        actions: [{ label: "Cancel", onSelect: evidence.cancel }],
      }
    case "done":
      return {
        tone: failures.length > 0 ? "note" : "done",
        text: `Evidence saved to ${path}${failures.length > 0 ? `. ${plural(failures.length, "item")} missing or cut off` : ""}`,
        detail: failures.join("\n") || undefined,
        actions: [{ label: "Show in folder", onSelect: evidence.reveal }],
        onDismiss,
      }
    case "failed":
      return {
        tone: "failed",
        text: `Could not save the evidence: ${error}`,
        onDismiss,
      }
    default:
      return null
  }
}
