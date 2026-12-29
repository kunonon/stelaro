// Among the result rows of the detail pane and the add pane, those that report the current state of
// the cluster
import { daySeconds } from "@/adapter/in/components/date-time"
import type { DetailResult } from "@/adapter/in/hooks/useDetailActions"
import type { UnconfirmedView } from "@/adapter/in/hooks/useManifestEditor"
import {
  isSameKind,
  NAMESPACE_KIND,
  type ResourceKind,
} from "@/domain/resource"

type Action = NonNullable<DetailResult["actions"]>[number]

const PVC = { group: "", kind: "PersistentVolumeClaim" }

// What is not restored by recreating
function notRestored(kind: ResourceKind): string | null {
  if (isSameKind(kind, NAMESPACE_KIND))
    return "The resources that were in it do not come back."
  return kind.group === PVC.group && kind.kind === PVC.kind
    ? "The data in the volume does not come back."
    : null
}

// The open resource no longer exists, or was recreated as a different object with the same name
export function lostResult({
  kind,
  goneAt,
  recreated,
  editingOld,
  readAt,
  now,
  recreate,
  onShowNew,
}: {
  kind: ResourceKind
  // The time it was confirmed to be gone
  goneAt: number | null
  // A different object was found, but the previous one is still shown
  recreated: boolean
  // The new object is shown, but whether the YAML edit belongs to the previous one
  editingOld: boolean
  // The time the shown content was last read
  readAt: number | null
  now: number
  recreate: Pick<Action, "disabled" | "onSelect">
  onShowNew: () => void
}): DetailResult | null {
  const last = readAt === null ? "" : `Last read at ${daySeconds(readAt, now)}`
  if (goneAt !== null)
    return {
      tone: "note",
      text: "This resource no longer exists",
      detail: [
        `${last}, not found at ${daySeconds(goneAt, now)}.`,
        notRestored(kind),
      ]
        .filter(Boolean)
        .join("\n"),
      actions: [{ label: "Recreate…", ...recreate }],
    }
  const text = "This is a new resource with the same name"
  if (recreated)
    return {
      tone: "note",
      text,
      detail: `The old one is still shown. ${last}.`,
      actions: [{ label: "Show the new one", onSelect: onShowNew }],
    }
  return editingOld
    ? {
        tone: "note",
        text,
        detail:
          "Your edits were made to the old one. Revert them in YAML to edit the new one.",
      }
    : null
}

// Changed elsewhere after editing started. writers are the names recorded as having written in the
// meantime.
export function driftResult(writers: string[], reload: Action): DetailResult {
  return {
    tone: "note",
    text: "Changed on the cluster",
    detail: [
      "Your edits are kept, but they are based on an older version.",
      writers.length > 0 ? `Last writers: ${writers.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    actions: [reload],
  }
}

export const STATUS_DRIFT: DetailResult = {
  tone: "note",
  text: "Only the status changed on the cluster",
  detail:
    "Review and save uses the latest version. Saving may still be refused if it changes again after the review.",
}

const NOUN = { update: "save", create: "creation" }

// A save or create that got no response. checking means a confirming response is awaited.
// reload reads the latest version while keeping the edit, when completion cannot be claimed. open
// opens the object with the same name found on create.
// causes are operations that open things that may have caused the missing response (webhook
// configurations).
export function confirmResult(
  check: UnconfirmedView | null,
  {
    checking,
    now,
    reload,
    open,
    causes = [],
  }: {
    checking: boolean
    now: number
    reload?: Action
    open?: Action
    causes?: readonly Action[]
  },
): DetailResult | null {
  if (!check) return null
  const { mode, reason, checked, readError, onCheck, onDismiss } = check
  const again: Action = { label: "Check result", onSelect: onCheck }
  if (checking)
    return {
      tone: "progress",
      text: `Checking the result of the ${NOUN[mode]}…`,
    }
  if (!checked)
    return {
      tone: "failed",
      text: readError
        ? "Could not check the result"
        : `Could not confirm the result of the ${NOUN[mode]}`,
      detail: readError || reason,
      actions: [again, ...causes],
      onDismiss,
    }
  const at = daySeconds(checked.at, now)
  const { answer, basis } = checked.result
  switch (answer) {
    case "applied":
      return {
        tone: "done",
        text: "Your change was applied",
        detail: `Checked at ${at}. ${basis}`,
        actions: open ? [open] : [],
        onDismiss,
      }
    case "notApplied":
      return {
        tone: "note",
        text: `Not applied as of ${at}`,
        detail: basis,
        actions: [...(reload ? [reload] : []), again, ...causes],
        onDismiss,
      }
    case "unknown":
      return {
        tone: "note",
        text: "Cannot tell whether your change was applied",
        detail: `Checked at ${at}. ${basis}`,
        // An object with the same name can be opened and compared even if stelaro cannot claim to
        // have created it
        actions: [reload, open, again, ...causes].filter(
          (action) => action !== undefined,
        ),
        onDismiss,
      }
  }
}

// The text asked before leaving until completion is confirmed. null if none.
export const unconfirmedNote = (check: UnconfirmedView | null) =>
  check && check.checked?.result.answer !== "applied"
    ? `The result of the ${NOUN[check.mode]} is not confirmed.`
    : null
