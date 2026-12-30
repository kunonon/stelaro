import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import { SENDING } from "@/domain/change"
import { uidOf } from "@/domain/overview"
import { resizeBlocker } from "@/domain/pod-resize"
import { isSameKind, POD_KIND } from "@/domain/resource"

// The "Resize…" placed in the Resources section. Only opens the work screen for changing values;
// sends no change.
export function resizeActions({
  target,
  object,
  readError,
  busy,
  openWork,
}: DetailActionContext): DetailAction[] {
  if (!isSameKind(target.kind, POD_KIND)) return []
  return [
    {
      id: "resize",
      label: "Resize…",
      group: "change",
      section: "resources",
      primary: false,
      changes: true,
      needs: { verb: "patch", subresource: "resize" },
      disabled: busy
        ? SENDING
        : uidOf(object)
          ? resizeBlocker(object)
          : readError
            ? "This pod could not be read"
            : "This pod has not been read yet",
      select: () => openWork("resize"),
    },
  ]
}
