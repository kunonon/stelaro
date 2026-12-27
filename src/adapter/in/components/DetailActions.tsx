import { use } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { EntryMenu } from "@/adapter/in/components/EntryMenu"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import type { DetailAction } from "@/adapter/in/hooks/useDetailActions"
import { Button } from "@/adapter/in/ui/button"
import { DeleteIcon, KillIcon, LockIcon } from "@/adapter/in/ui/icons"
import { Spinner } from "@/adapter/in/ui/spinner"

const ICONS = { delete: DeleteIcon, kill: KillIcon }

// Number of buttons shown in the header. The rest go into Actions (more would make the title
// unreadable at the minimum width).
const BUTTON_LIMIT = 2

// Order within Actions.
const GROUPS: DetailAction["group"][] = [
  "change",
  "move",
  "inspect",
  "keep",
  "remove",
]

// Operations placed in the detail pane header: up to two buttons and an Actions menu holding the
// rest. While readonly, operations that change the cluster are not removed but disabled with a
// reason.
export function DetailActions({
  actions: all,
  readOnly,
  onSelect,
}: {
  actions: DetailAction[]
  readOnly: boolean
  onSelect: (action: DetailAction) => void
}) {
  const lockReason = use(LockReasonContext)
  // Operations placed inside a section are output by the section with ActionButton.
  const actions = all.filter(({ section }) => !section)
  const buttons = actions
    .filter(({ primary }) => primary)
    .slice(0, BUTTON_LIMIT)
  const rest = GROUPS.flatMap((group) =>
    actions.filter(
      (action) => action.group === group && !buttons.includes(action),
    ),
  )
  const reasonOf = ({ changes, disabled }: DetailAction) =>
    readOnly && changes ? lockReason : disabled
  const entryOf = (action: DetailAction): MenuEntry => ({
    id: action.id,
    label: action.label,
    group: action.group,
    disabled: reasonOf(action),
    select: () => onSelect(action),
  })
  // Operations that go into the same level are gathered into one item at the position of the first.
  const menuEntries = (listed: DetailAction[]): MenuEntry[] =>
    listed.flatMap((action) => {
      const { under, group } = action
      if (!under) return [entryOf(action)]
      const members = listed.filter((other) => other.under === under)
      return members[0] === action
        ? [
            {
              id: `under:${under}`,
              label: under,
              group,
              select: () => {},
              entries: members.map(entryOf),
            },
          ]
        : []
    })
  return (
    <>
      {buttons.map((action) => (
        <ActionButton
          key={action.id}
          action={action}
          readOnly={readOnly}
          onSelect={onSelect}
        />
      ))}
      <EntryMenu label="Actions" entries={menuEntries(rest)} />
    </>
  )
}

// One operation button. Used by the header and by sections that hold operations.
export function ActionButton({
  action,
  readOnly,
  onSelect,
}: {
  action: DetailAction
  readOnly: boolean
  onSelect: (action: DetailAction) => void
}) {
  const lockReason = use(LockReasonContext)
  const locked = readOnly && action.changes
  const reason = locked ? lockReason : action.disabled
  const Icon = action.icon && ICONS[action.icon]
  return (
    <DisabledHint
      reason={reason}
      icon={locked && <LockIcon className="size-3" />}
    >
      <Button
        variant="outline"
        size="sm"
        // Placing focus on it right after opening would let the description of why it is disabled
        // cover the title.
        data-sheet-skip-focus={locked ? "" : undefined}
        disabled={reason !== null}
        // Allow it to receive focus even while disabled. When the question bar disappears, focus
        // returns to the button from before the bar was shown. A disabled button does not receive
        // it, so after a failure focus would be nowhere.
        focusableWhenDisabled={reason !== null}
        onClick={() => onSelect(action)}
      >
        {locked ? (
          <LockIcon />
        ) : action.pending ? (
          <Spinner className="size-3.5" />
        ) : (
          Icon && <Icon />
        )}
        {action.label}
      </Button>
    </DisabledHint>
  )
}
