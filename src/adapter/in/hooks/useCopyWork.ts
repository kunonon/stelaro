import { useMemo, useState } from "react"
import {
  type ConnectedCluster,
  useConnectedTabs,
} from "@/adapter/in/hooks/useConnectedTabs"
import type { DetailWorkFrame } from "@/adapter/in/hooks/useDetailWorks"
import type { Tool } from "@/adapter/in/hooks/useToolPane"
import { type CreateStart, startCopy } from "@/domain/create-start"
import { type ResourceRef, refLabel } from "@/domain/resource"
import { lockReason } from "@/domain/write-access"

// The tab the copy is made from, and a function that opens the destination tab. Selectable tabs are
// received via useConnectedTabs.
export interface CopyTabs {
  // This tab's ID
  own: string

  // Selects that tab and opens a tool pane
  openIn: (tabId: string, tool: Tool) => void
}

export interface CopyWork extends DetailWorkFrame {
  tabs: readonly ConnectedCluster[]
  tabId: string | null
  onTabChange: (tabId: string) => void
  // null for kinds without a namespace
  namespace: string | null
  onNamespaceChange: (namespace: string) => void
  // Kind and name of what is created
  label: string
  start: CreateStart
  // Whether the selected tab is read-only
  readOnly: boolean
  // Why it cannot be created as is because it is outside the selected tab's writable scope. null if
  // none.
  outOfScope: string | null
  // Why it cannot proceed. null if it can.
  blocked: string | null
  onOpen: () => void
}

// The work screen for choosing where (tab and namespace) to create a copy of the open resource.
// Sends nothing here; passes the body to the selected tab's add-resource pane.
export function useCopyWork({
  target,
  object,
  copy: { own, openIn },
  hidden,
  unsaved,
  closeWork,
}: {
  target: ResourceRef
  object: unknown
  copy: CopyTabs
  // Whether Secret values are masked. While masked, values are not passed to the copy.
  hidden: boolean
  unsaved: boolean
  closeWork: () => void
}): CopyWork | null {
  const tabs = useConnectedTabs()
  const [tabId, setTabId] = useState(own)
  const [namespace, setNamespace] = useState(target.namespace)
  // If the tab is closed after being selected, ask to choose again
  const chosen = tabs.find(({ id }) => id === tabId)
  const place = namespace?.trim() ?? null
  const samePlace = tabId === own && place === target.namespace
  const start = useMemo(
    () =>
      object === null || hidden
        ? null
        : startCopy(object, { namespace: place, samePlace, unsaved }),
    [object, hidden, place, samePlace, unsaved],
  )
  if (!start) return null
  const access = chosen?.access ?? null
  const readOnly = access?.kind === "readOnly"
  const reset = () => {
    setTabId(own)
    setNamespace(target.namespace)
  }
  const blocked = !chosen
    ? "Select a connected tab first"
    : place === ""
      ? "Enter a namespace first"
      : null
  return {
    title: "Create a copy",
    dirty: tabId !== own || namespace !== target.namespace,
    discard: reset,
    tabs,
    tabId,
    onTabChange: setTabId,
    namespace,
    onNamespaceChange: setNamespace,
    label: refLabel({
      ...target,
      name: samePlace ? `${target.name}-copy` : target.name,
    }),
    start,
    readOnly,
    outOfScope:
      access && !readOnly && place !== "" ? lockReason(access, place) : null,
    blocked,
    onOpen: () => {
      if (blocked) return
      reset()
      closeWork()
      openIn(tabId, { kind: "create", resource: target.kind, start })
    },
  }
}
