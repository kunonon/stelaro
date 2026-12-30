import { recordActions } from "@/adapter/in/hooks/record-actions"
import { resizeActions } from "@/adapter/in/hooks/resize-action"
import { restartUsersActions } from "@/adapter/in/hooks/restart-users-action"
import { runActions } from "@/adapter/in/hooks/run-action"
import { runLocallyActions } from "@/adapter/in/hooks/run-locally-actions"
import { traceActions } from "@/adapter/in/hooks/trace-actions"
import type { Autoscalers } from "@/adapter/in/hooks/useAutoscalers"
import type { ChangeQueue } from "@/adapter/in/hooks/useChangeQueue"
import { useClaimActions } from "@/adapter/in/hooks/useClaimActions"
import { useCronJobActions } from "@/adapter/in/hooks/useCronJobActions"
import { useDeleteAction } from "@/adapter/in/hooks/useDeleteAction"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useEvictAction } from "@/adapter/in/hooks/useEvictAction"
import type { Evidence } from "@/adapter/in/hooks/useEvidence"
import { isolateActions } from "@/adapter/in/hooks/useIsolateWork"
import { useLinkActions } from "@/adapter/in/hooks/useLinkActions"
import type { ManagedBySection } from "@/adapter/in/hooks/useManagedBy"
import type { MeasuresValue } from "@/adapter/in/hooks/useMeasures"
import { useNodeActions } from "@/adapter/in/hooks/useNodeActions"
import type { NodeDrain } from "@/adapter/in/hooks/useNodeDrain"
import { useNotifyAction } from "@/adapter/in/hooks/useNotifyAction"
import { usePodActions } from "@/adapter/in/hooks/usePodActions"
import { useServiceDraft } from "@/adapter/in/hooks/useServiceDraft"
import type { StorageValue } from "@/adapter/in/hooks/useStorage"
import type { UsedBySection } from "@/adapter/in/hooks/useUsedBy"
import { useWorkloadActions } from "@/adapter/in/hooks/useWorkloadActions"
import type { AccessNeed } from "@/domain/access"
import type { ResultLine } from "@/domain/change"
import { onMap } from "@/domain/map-locate"
import { uidOf } from "@/domain/overview"
import { isSameKind, namespaceOfRow, POD_KIND } from "@/domain/resource"
import { appLabelOf, type Label } from "@/domain/row-labels"
import type { SavedLink } from "@/domain/settings"

// What is asked in the bar below the heading. A question is at most 3 lines and one input. Anything
// more becomes a work screen.
export interface DetailQuestion {
  question: string
  cancel: string
  confirm: string
  // Caution lines shown below the question
  notes?: string[]
  // Input of a name confirmation, a number or a quantity (20Gi). Enter in number and quantity
  // inputs does not confirm.
  input?: {
    kind: "text" | "number" | "quantity"
    label: string
    value: string
    onChange: (value: string) => void
  }
  // Why confirm cannot be pressed. null if it can.
  blocked?: string | null
  // What can be done before answering. Placed to the left of cancel.
  aside?: { label: string; onSelect: () => void }
  onConfirm: () => void
  onCancel: () => void
}

// The one line of progress and result after sending
export interface DetailResult extends ResultLine {
  // A progress count appended to the text ("2 of 5 logs"). Not announced on every change.
  progress?: string
  // Starts reading again after progress reading stopped
  onCheckAgain?: () => void
  // Next steps listed below the text. disabled is why it cannot be pressed.
  actions?: { label: string; disabled?: string | null; onSelect: () => void }[]
  onDismiss?: () => void
  // Long-running progress. Put in the same order as completed ones so it does not hide other
  // operations' results.
  background?: boolean
}

// A detail pane operation. The operation's hook holds the question state, and the text is built on
// every render (so no question with old values remains).
export interface DetailAction {
  id: string
  label: string
  // Order within Actions
  group: "change" | "move" | "inspect" | "keep" | "remove"
  // The submenu heading for operations placed in a level under Actions
  under?: string
  // For an operation placed inside a section, that section. Shown in neither the heading nor
  // Actions.
  section?:
    | "rollout"
    | "pods"
    | "resources"
    | "storage"
    | "volumes"
    | "ports"
    | "stuck"
    | "used-by"
  // Whether to show it as a heading button. Only the first 2 are shown; the rest go into Actions.
  primary: boolean
  // Whether it changes the cluster. During readonly, the component disables it and shows why.
  changes: boolean
  // Why it cannot be pressed. null if it can.
  disabled: string | null
  // Permission needed for the request sent. If found missing, withAccess disables it and shows why.
  needs?: AccessNeed
  icon?: "delete" | "kill"
  // Text of what is lost by leaving this resource while in progress. null if not in progress.
  pending?: string | null
  select: () => void
  // Cancels the read before raising a question. Called when something else is asked.
  withdraw?: () => void
  question?: DetailQuestion | null
  result?: DetailResult | null
}

export interface DetailActionContext extends DetailContext {
  // The connection target's name. Shown in questions confirming a change.
  connectionName: string
  // Why the object could not be read. Empty if read.
  readError: string
  // Text of what is lost when deleting closes the pane or returns to the previous resource. Empty
  // if none. Begins with a space.
  lossNote: string
  // The party that may revert the change. Added to the question's caution.
  managedBy: ManagedBySection | null
  // The HPA list the overview section keeps reading. null if not reading.
  autoscalers: Autoscalers | null
  // Whether a work screen is sending a change. Do not change the same thing through two paths at
  // once.
  busy: boolean
  // Values of the PersistentVolumeClaim Storage section. null for other kinds.
  storage: StorageValue | null
  // Values measured once when pressed, and the operation. null for inapplicable kinds.
  measures: MeasuresValue | null
  // What uses this ConfigMap or Secret. null for other kinds.
  usedBy: UsedBySection | null
  // Whether YAML has unsaved edits or a save is in progress. Meanwhile, operations changing the
  // same thing are not accepted.
  editing: boolean
  // This resource was changed. Re-read the object and the screens shown.
  onChanged: () => void
  // The latest object of this resource read while watching the change
  onRead: (object: unknown) => void
  // The sequential change process. The cluster tab holds only one, and it continues after closing
  // the pane.
  changeQueue: ChangeQueue
  // The Node drain process. The cluster tab holds only one.
  nodeDrain: NodeDrain
  // Operations leaving this resource go through this (asks if something would be lost)
  leave: (to: "close" | "away", go: () => void) => void
  // Opens a work screen. id is the name of a value in useDetailWorks.
  openWork: (id: string) => void
  // The open work screen
  workId: string | null
  // Export of the investigation evidence
  evidence: Evidence
  // Searches all kinds for resources in that namespace (all if null). With label, only those having
  // that label.
  showNamespace: (namespace: string | null, label?: Label) => void
  // Opens this resource in another cluster's tab. disabled is why it cannot open.
  openElsewhere: { disabled: string | null; select: () => void }
  // Finished deleting this resource
  onDeleted: () => void
  // Whether closing the pane now would lose a half-written draft, a terminal, a file transfer or an
  // open work screen
  losesWork: boolean
  // Links from Global Settings and the context name that provides them
  links: readonly SavedLink[]
  contextName: string
  // Opens an external URL after showing a confirmation bar
  askLink: (url: string) => void
}

// Disables operations found to lack permission. If there is another reason, that one comes first.
export const withAccess = (
  actions: readonly DetailAction[],
  denied: (need: AccessNeed) => string | null,
): DetailAction[] =>
  actions.map((action) =>
    action.needs && action.disabled === null
      ? { ...action, disabled: denied(action.needs) }
      : action,
  )

// Detail pane operations. To add one, make a hook in hooks/use<Topic>Actions.ts and add one line
// here.
// Return an empty list for inapplicable kinds. Within the same group, they are ordered as written
// here.
export function useDetailActions(context: DetailActionContext): DetailAction[] {
  return [
    ...usePodActions(context),
    ...useEvictAction(context),
    ...useNodeActions(context),
    ...useWorkloadActions(context),
    ...resizeActions(context),
    ...runActions(context),
    ...isolateActions(context),
    ...restartUsersActions(context),
    ...useClaimActions(context),
    ...useCronJobActions(context),
    ...(context.measures?.actions ?? []),
    ...traceActions(context),
    ...useNotifyAction(context),
    ...useServiceDraft(context),
    ...moveActions(context),
    ...runLocallyActions(context),
    // Placed after the moving operations (within the same move group, in the order written here)
    ...useLinkActions(context),
    ...recordActions(context),
    ...useDeleteAction(context),
  ]
}

function moveActions({
  target,
  object,
  leave,
  showNamespace,
  showOnMap,
  openElsewhere,
}: DetailActionContext): DetailAction[] {
  // The namespace of this resource. For a Namespace itself, its name.
  const namespace = namespaceOfRow(target.kind, target)
  const app = appLabelOf(object)
  // Closes the pane along with its history
  const move = (id: string, label: string, go: () => void): DetailAction => ({
    id,
    label,
    group: "move",
    primary: false,
    changes: false,
    disabled: null,
    select: () => leave("close", go),
  })
  const isPod = isSameKind(target.kind, POD_KIND)
  return [
    ...(onMap(target.kind)
      ? [
          {
            ...move("show-on-map", "Show on map", () => {}),
            // A Pod is chosen by uid, not decided by name
            disabled:
              isPod && uidOf(object) === ""
                ? "The Pod has not been read yet"
                : null,
            // Whether it is OK to leave is asked by showOnMap
            select: showOnMap,
          },
        ]
      : []),
    ...(namespace === null
      ? []
      : [
          move("show-namespace", `Show resources in ${namespace}`, () =>
            showNamespace(namespace),
          ),
        ]),
    // An app of the same name may exist in another namespace, so narrow to this resource's
    // namespace
    ...(app
      ? [
          move("show-app", "Show app", () =>
            showNamespace(target.namespace, app),
          ),
        ]
      : []),
    // Lay the tool pane on top with the pane left open. Nothing is lost, so it does not go through
    // leave.
    {
      id: "open-elsewhere",
      label: "Open in another tab…",
      group: "move",
      primary: false,
      changes: false,
      ...openElsewhere,
    },
  ]
}
