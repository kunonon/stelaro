import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import { uidOf } from "@/domain/overview"
import { isSameKind, POD_KIND } from "@/domain/resource"

export const TRACE = "trace"

// Opens the screen that traces through the configuration from a Pod to a destination. It only
// reads, so it is usable during Read-only.
export function traceActions({
  target,
  object,
  openWork,
}: DetailActionContext): DetailAction[] {
  if (!isSameKind(target.kind, POD_KIND)) return []
  return [
    {
      id: TRACE,
      label: "Trace connection…",
      group: "inspect",
      primary: false,
      changes: false,
      disabled: uidOf(object) === "" ? "This pod has not been read yet" : null,
      select: () => openWork(TRACE),
    },
  ]
}
