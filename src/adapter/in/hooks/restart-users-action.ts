import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"

// The "Restart workloads…" placed in the Used by section. Only opens the work screen for selecting
// and checking; sends no change.
// The required permission differs by workload kind, so the work screen checks per row.
export const restartUsersActions = ({
  usedBy,
  openWork,
}: DetailActionContext): DetailAction[] =>
  usedBy && usedBy.restartable.length > 0
    ? [
        {
          id: "restart-users",
          label: "Restart workloads…",
          group: "change",
          section: "used-by",
          primary: false,
          changes: false,
          disabled: null,
          select: () => openWork("restartUsers"),
        },
      ]
    : []
