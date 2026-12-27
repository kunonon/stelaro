import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import { POD_EXEC_NEED } from "@/adapter/in/hooks/useMeasures"
import { ownsPods } from "@/domain/workload-pods"

// Opens the screen that runs the same command once in each owned Pod. Shown only for kinds whose
// Pod owner can be verified by uid.
export function runActions({
  object,
  openWork,
}: DetailActionContext): DetailAction[] {
  if (!ownsPods(object)) return []
  return [
    {
      id: "run-command",
      label: "Run command…",
      group: "change",
      primary: false,
      changes: true,
      needs: POD_EXEC_NEED,
      disabled: null,
      select: () => openWork("run"),
    },
  ]
}
