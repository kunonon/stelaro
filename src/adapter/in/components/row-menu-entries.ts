import { DETAIL_TABS, type RowWork } from "@/adapter/in/components/detail-tabs"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import { ROW_TAB_KEYS } from "@/adapter/in/components/row-keys"
import type { DetailTab } from "@/adapter/in/hooks/useDetailSections"

// Entries of the row right-click menu in the list and all-kinds search results. Built only here so
// that both lists have the same entries.
export function rowMenuEntries({
  name,
  rowNamespace,
  namespace,
  tabs = [],
  works = [],
  reference,
  onOpen,
  onCopy,
  onShowNamespace,
}: {
  name: string
  // The namespace the row's resource is in. null for kinds without namespaces and for Namespace
  // rows.
  rowNamespace: string | null
  // The namespace containing the row's resource. For a Namespace row, its name. null if none.
  namespace: string | null
  // Tabs openable for the kind. Empty for disappeared rows.
  tabs?: readonly DetailTab[]
  // Work screens openable for the kind. Empty for disappeared rows.
  works?: readonly RowWork[]
  // The text "Copy reference" copies. Not shown if not passed (disappeared rows).
  reference?: () => string
  // Opens the detail pane: on that tab if tab is passed, on that work screen if work is passed
  onOpen: (tab?: DetailTab, work?: string) => void
  onCopy: (text: string) => void
  // Searches all kinds for resources in that namespace
  onShowNamespace: (namespace: string) => void
}): MenuEntry[] {
  const entries: MenuEntry[] = [
    {
      id: "open",
      label: "Open details",
      group: "open",
      select: () => onOpen(),
    },
    ...tabs.map((tab) => ({
      id: `open-${tab}`,
      label: `Open ${DETAIL_TABS.find(({ value }) => value === tab)?.label}`,
      group: "open",
      key: ROW_TAB_KEYS[tab],
      select: () => onOpen(tab),
    })),
    ...works.map(({ id, label }) => ({
      id: `work-${id}`,
      label,
      group: "open",
      select: () => onOpen(undefined, id),
    })),
    {
      id: "copy-name",
      label: "Copy name",
      group: "copy",
      select: () => onCopy(name),
    },
  ]
  if (reference && rowNamespace !== null)
    entries.push({
      id: "copy-path",
      label: "Copy namespace/name",
      group: "copy",
      select: () => onCopy(`${rowNamespace}/${name}`),
    })
  if (reference)
    entries.push({
      id: "copy-reference",
      label: "Copy reference",
      group: "copy",
      select: () => onCopy(reference()),
    })
  if (namespace !== null) {
    entries.push({
      id: "show-namespace",
      label: `Show resources in ${namespace}`,
      group: "move",
      select: () => onShowNamespace(namespace),
    })
  }
  return entries
}
