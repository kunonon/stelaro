import { useEffect, useRef, useState } from "react"
import { checkNamespaces } from "@/adapter/in/hooks/check-namespaces"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import {
  kindInTab,
  type Place,
  type PlaceNotice,
  type TabKindsOf,
} from "@/adapter/in/hooks/place"
import {
  type ConnectedCluster,
  useConnectedTabs,
} from "@/adapter/in/hooks/useConnectedTabs"
import {
  groupedKind,
  noNamespaceText,
  placeLabel,
  problemOf,
  problemText,
  uncheckedNamespaceText,
} from "@/domain/elsewhere"
import type { ResourceKind } from "@/domain/resource"
import { exactNamespaces, parseQuery } from "@/domain/search-query"
import type { ClusterApi } from "@/port/cluster-api"

export interface OpenElsewhere {
  tabs: readonly ConnectedCluster[]
  tabId: string | null
  onTabChange: (tabId: string) => void
  // Reason it cannot open. null if it can.
  blocked: string | null
  // Whether it is checking on the chosen tab.
  checking: boolean
  onOpen: () => void
  onCancel: () => void
}

// Opens the current place in another chosen tab. After the click, checks by name whether the
// detail's resource and namespace are in that cluster; if not, opens only the list, with a notice
// saying so. If it cannot be checked, does not assume, and opens as is. live is whether this pane
// is on screen. If it is closed or moved to another tab during the check, the result that arrives
// does not switch tabs.
export function useOpenElsewhere(
  api: Pick<ClusterApi, "readObject">,
  {
    connectionId,
    place,
    kindsOf,
    live,
    onOpen,
  }: {
    connectionId: string
    place: Place
    kindsOf: TabKindsOf
    live: boolean
    onOpen: (tabId: string, place: Place, notice: PlaceNotice | null) => void
  },
): OpenElsewhere {
  const tabs = useConnectedTabs().filter(
    (tab) => tab.connectionId !== connectionId,
  )
  // If there is only one destination, selects it from the start.
  const [chosen, setChosen] = useState<string | null>(
    tabs.length === 1 ? tabs[0].id : null,
  )
  const tab = tabs.find(({ id }) => id === chosen)
  // The check in progress. Set to null when canceled, discarding the result that arrives.
  const [run, setRun] = useState<{ tab: ConnectedCluster } | null>(null)
  const current = useRef<object | null>(null)
  const cancel = () => {
    current.current = null
    setRun(null)
  }
  // Cancels if, during the check, the chosen tab is closed or reconnected into a different
  // connection.
  const lost =
    run !== null &&
    (!live ||
      !tabs.some(
        ({ id, connectionId }) =>
          id === run.tab.id && connectionId === run.tab.connectionId,
      ))
  if (lost) setRun(null)
  useEffect(() => {
    if (run === null) current.current = null
  }, [run])
  useEffect(
    () => () => {
      current.current = null
    },
    [],
  )

  const open = async () => {
    if (!tab || run) return
    const token = {}
    current.current = token
    setRun({ tab })
    const found = await placeIn(api, tab, place, kindsOf)
    if (current.current !== token) return
    cancel()
    onOpen(tab.id, found.place, found.notice)
  }
  return {
    tabs,
    tabId: chosen,
    onTabChange: (tabId) => {
      cancel()
      setChosen(tabId)
    },
    blocked: tab ? null : "Select a connected tab first",
    checking: run !== null,
    onOpen: () => void open(),
    onCancel: cancel,
  }
}

// Decides the place to open in the chosen tab and the notice to add.
async function placeIn(
  api: Pick<ClusterApi, "readObject">,
  { connectionId, name: cluster, signIn }: ConnectedCluster,
  place: Place,
  kindsOf: TabKindsOf,
): Promise<{ place: Place; notice: PlaceNotice | null }> {
  // That requests will not succeed is reported by the connection row and contents of the
  // destination.
  if (signIn) return { place, notice: null }
  const { detail } = place
  const tabKinds = kindsOf(connectionId)
  const texts: string[] = []
  const unserved = (kind: ResourceKind) =>
    problemText({ kind: "unserved", what: groupedKind(kind) }, "", cluster)

  const found = detail && kindInTab(tabKinds, detail.target.kind)
  // Versions can differ between clusters, so switches to that cluster's kind. null once known to be
  // absent.
  let target = detail && {
    ...detail.target,
    kind: found?.state === "served" ? found.kind : detail.target.kind,
  }
  if (detail && found?.state === "unserved") {
    texts.push(unserved(detail.target.kind))
    target = null
  }
  // Also checks the list's kind. If it cannot be decided, the reason it cannot be read appears in
  // the message the destination shows instead of the list.
  if (
    place.kind &&
    kindInTab(tabKinds, place.kind).state === "unserved" &&
    !texts.includes(unserved(place.kind))
  )
    texts.push(unserved(place.kind))

  // The search namespace is not applied to lists of kinds without namespaces.
  const searched =
    place.search === null || place.kind?.namespaced === false
      ? []
      : (exactNamespaces(parseQuery(place.search)) ?? [])
  const names = [
    ...new Set([...searched, ...(target?.namespace ? [target.namespace] : [])]),
  ]
  const read = target
  const [namespaces, object] = await Promise.all([
    checkNamespaces(api, connectionId, names),
    read &&
      sendAlways("", () =>
        api.readObject(connectionId, read, ["metadata/uid"]),
      ),
  ])
  if (namespaces.missing.length > 0)
    texts.push(noNamespaceText(namespaces.missing, cluster))
  if (target && object?.kind === "refused" && object.code === 404) {
    // If the list of kinds has not been read, this 404 may mean the kind does not exist.
    if (found?.state === "served") {
      // That the namespace is missing has been reported above.
      if (!namespaces.missing.includes(target.namespace ?? ""))
        texts.push(
          problemText(
            problemOf(object.code, object.error),
            placeLabel(target),
            cluster,
          ),
        )
      target = null
    }
  }
  // If the detail could be read, the namespace exists.
  const exists = object?.kind === "read" ? target?.namespace : null
  for (const { name, reason } of namespaces.unchecked)
    if (name !== exists && searched.includes(name))
      texts.push(uncheckedNamespaceText(name, cluster, reason))
  return {
    place: { ...place, detail: detail && target && { ...detail, target } },
    notice:
      texts.length === 0
        ? null
        : {
            text: texts.join(" "),
            offersAllNamespaces: namespaces.missing.some((name) =>
              searched.includes(name),
            ),
          },
  }
}
