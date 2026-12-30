import type { CenterScreen } from "@/adapter/in/components/center-screens"
import type { DetailEntry } from "@/adapter/in/hooks/useDetailPane"
import {
  type KindListState,
  kindReadError,
} from "@/adapter/in/hooks/useManagedBy"
import { sameKindIn } from "@/domain/elsewhere"
import type { ResourceKind } from "@/domain/resource"

// A place within a cluster tab. The same shape for opening in another tab, opening within this tab,
// and keeping viewed places in history.
export interface Place {
  // The center screen. null means unchanged.
  view: CenterScreen | "list" | null
  // The search text. null means unchanged.
  search: string | null
  // The kind when search is limited to one kind. Used to rewrite the kind notation for the opening
  // tab.
  kind: ResourceKind | null
  // What to show in the detail pane. null closes the shown detail pane.
  // work is the work screen opened first.
  detail: Pick<DetailEntry, "target" | "tab" | "work" | "siblings"> | null
}

// A notice attached when opening a place. Passed only when search changed.
export interface PlaceNotice {
  text: string
  // Whether the search's namespace did not exist. Adds an operation that removes only the namespace
  // condition.
  offersAllNamespaces: boolean
}

// The kinds a tab read. Looked at from another tab when pressed.
export interface TabKinds {
  kinds: readonly ResourceKind[]
  kindList: KindListState
  // The notice when not all kinds of the cluster could be read
  note: string | null
}
// null for tabs not yet drawn
export type TabKindsOf = (connectionId: string) => TabKinds | null

// The same kind in another tab. unserved means that cluster does not serve it. reason is why it
// cannot be determined because the kind list is unread.
export type FoundKind =
  | { state: "served"; kind: ResourceKind }
  | { state: "unserved" }
  | { state: "unknown"; reason: string }

export function kindInTab(tab: TabKinds | null, kind: ResourceKind): FoundKind {
  const found = tab && sameKindIn(tab.kinds, kind)
  if (found) return { state: "served", kind: found }
  const reason = tab
    ? kindReadError(tab.kindList, kind.group)
    : "the list of kinds is not read yet"
  return reason === null ? { state: "unserved" } : { state: "unknown", reason }
}
