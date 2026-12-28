import type { ClusterConnection, KubeconfigSource } from "@/domain/cluster"
import { isLaunched, type LaunchRequest, launchSearch } from "@/domain/launch"
import {
  clusterKeyOf,
  emptyCluster,
  type SavedCluster,
  tidyCluster,
} from "@/domain/saved-cluster"
import type { ServerVersion } from "@/domain/server-version"

// The ID of the tab showing app-wide settings (Global Settings). Only one opens.
export const SETTINGS_TAB_ID = "settings"

// The source of a connection restored at next launch. Pasted kubeconfigs hold no body (it contains
// secrets, so it is not saved). seal is the file mark, made by Rust with a key. At next launch, the
// file is not read until Rust verifies the mark. null if there was no key. wsl is a kubeconfig
// inside a WSL distribution; a null path is the standard path. seal plays the same role as for
// files. Until the mark is verified, the distribution must not be read (so that merely rewriting
// the settings file cannot make it read a never-chosen place at startup). No screen writes path,
// and Rust reads only the standard path.
export type SavedSource =
  | { kind: "default" }
  | { kind: "file"; path: string; seal: string | null }
  | { kind: "text" }
  | {
      kind: "wsl"
      distribution: string
      path: string | null
      seal: string | null
    }

// A connection restored at next launch. fingerprint is a match value Rust makes, sent back to Rust
// when connecting automatically. null means no automatic connection (no key, or the user canceled
// auto-connect). readonly is not held (restored tabs always open Read-only). awsProfile is the AWS
// profile used when connecting. null keeps the kubeconfig as is.
export interface ConnectionTarget {
  source: SavedSource
  context: string
  fingerprint: string | null
  awsProfile: string | null
}

// The string deciding whether it is the same connection. Decided by source, context and AWS
// profile. The fingerprint and seal change just by replacing tokens or keys, so they are not
// included.
export function targetId({
  source,
  context,
  awsProfile,
}: ConnectionTarget): string {
  return JSON.stringify([
    source.kind,
    source.kind === "wsl" ? source.distribution : null,
    source.kind === "wsl" || source.kind === "file" ? source.path : null,
    context,
    awsProfile,
  ])
}

// The view shown in the center of a tab.
export const TAB_VIEWS = ["list", "map"] as const
export type TabView = (typeof TAB_VIEWS)[number]

// One saved tab. The Global Settings tab is not saved.
export interface SavedTab {
  target: ConnectionTarget | null
  // Search text. null means not yet remembered (start with the search right after connecting).
  search: string | null
  view: TabView
}

// Turns the source into the saved form. Built only from allowed fields (kind, path, seal), bringing
// in no pasted bodies or other fields.
export function savedSourceOf(
  source: KubeconfigSource,
  seal: string | null,
): SavedSource {
  switch (source.kind) {
    case "default":
      return { kind: "default" }
    case "file":
      return { kind: "file", path: source.path, seal }
    case "text":
      return { kind: "text" }
    case "wsl":
      return {
        kind: "wsl",
        distribution: source.distribution,
        path: null,
        seal,
      }
  }
}

// One tab, rendered by kind. The settings tab's connection is fixed to null, so the types prevent a
// settings tab with a connection.
export type Tab =
  // While there is no connection, show the cluster picker; once connected, the resource screen.
  | {
      kind: "cluster"
      id: string
      connection: ClusterConnection | null
      // The target to restore at next launch. Set on connect; a restored tab keeps it even while
      // still on the picker (so closing without auto-connecting can restore it again next time).
      // null for new tabs. Omitted is the same as null (so there are no more places that must
      // create the value).
      target?: ConnectionTarget | null
      // Search and view restored at next launch. Omitted is the same as SavedTab's initial values
      // (null and "list").
      search?: string | null
      view?: TabView
      // Values of a pasted kubeconfig's cluster. Not saved to the settings file, so held here until
      // the tab closes.
      pasted?: SavedCluster
      // The connection passed by a launch from a terminal. Removed once connected.
      launch?: LaunchRequest
    }
  // Shows app-wide settings.
  | { kind: "settings"; id: typeof SETTINGS_TAB_ID; connection: null }

export interface TabsState {
  tabs: Tab[]
  activeId: string
  // The number of the next tab to open. Held as state so IDs can be decided inside the reducer.
  nextNumber: number
}

export type TabsAction =
  | { type: "open" }
  // Opens a connection passed by a terminal launch in a cluster picker tab. atStart is the one
  // passed at startup, replacing the untouched first tab.
  | { type: "openLaunch"; launch: LaunchRequest; atStart: boolean }
  // Opens the settings tab. Selects it if open.
  | { type: "openSettings" }
  | { type: "close"; id: string }
  | { type: "select"; id: string }
  // Selects the right neighbor of the selected tab (left if step is -1). Wraps around at the ends.
  | { type: "selectAdjacent"; step: 1 | -1 }
  // Moves a tab to position to. to is the position after moving. Selection is unchanged.
  | { type: "move"; id: string; to: number }
  // Moves the selected tab to the right neighbor (left if step is -1). Does not move at the ends or
  // wrap around.
  | { type: "moveAdjacent"; step: 1 | -1 }
  | {
      type: "connect"
      id: string
      connection: ClusterConnection
      target: ConnectionTarget
    }
  // Reconnected. Replaces with the re-read API server version.
  | { type: "reconnected"; connectionId: string; version: ServerVersion }
  // Remembers the place viewed in the tab. If search is null, keeps the remembered search text.
  | { type: "remember"; id: string; search: string | null; view: TabView }
  // Restores the tabs open at the previous launch. Applied only while in the freshly started state.
  | { type: "restore"; tabs: SavedTab[]; activeTab: number }
  // Removes the fingerprint of the target to restore, so a tab whose auto-connect the user canceled
  // does not connect automatically from the next launch.
  | { type: "forgetFingerprint"; id: string }
  // Changes cluster values of a tab connected with a pasted kubeconfig. Nothing for other tabs.
  | {
      type: "changePasted"
      id: string
      change: (current: SavedCluster) => SavedCluster
    }

export function initialTabs(): TabsState {
  return {
    tabs: [{ kind: "cluster", id: "tab-1", connection: null }],
    activeId: "tab-1",
    nextNumber: 2,
  }
}

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  switch (action.type) {
    case "open":
      return openTab(state)
    case "openLaunch":
      return openTab(
        action.atStart && untouched(state) ? { ...state, tabs: [] } : state,
        action.launch,
      )
    case "openSettings":
      return state.tabs.some((tab) => tab.id === SETTINGS_TAB_ID)
        ? { ...state, activeId: SETTINGS_TAB_ID }
        : {
            ...state,
            tabs: [
              ...state.tabs,
              { kind: "settings", id: SETTINGS_TAB_ID, connection: null },
            ],
            activeId: SETTINGS_TAB_ID,
          }
    case "close": {
      const index = state.tabs.findIndex((tab) => tab.id === action.id)
      if (index === -1) return state
      const tabs = state.tabs.filter((tab) => tab.id !== action.id)
      // Never show a screen with zero tabs. Closing the last one opens a new tab.
      if (tabs.length === 0) return openTab({ ...state, tabs })
      // Closing the selected tab selects the right neighbor (the left if none).
      const activeId =
        state.activeId === action.id
          ? tabs[Math.min(index, tabs.length - 1)].id
          : state.activeId
      return { ...state, tabs, activeId }
    }
    case "select":
      return state.tabs.some((tab) => tab.id === action.id)
        ? { ...state, activeId: action.id }
        : state
    case "selectAdjacent": {
      const index = state.tabs.findIndex((tab) => tab.id === state.activeId)
      const count = state.tabs.length
      const next = state.tabs[(index + action.step + count) % count]
      return next.id === state.activeId
        ? state
        : { ...state, activeId: next.id }
    }
    case "move":
      return moveTab(state, action.id, action.to)
    case "moveAdjacent": {
      const index = state.tabs.findIndex((tab) => tab.id === state.activeId)
      return moveTab(state, state.activeId, index + action.step)
    }
    case "connect":
      // Only cluster tabs can hold a connection. Connections for missing tabs are ignored.
      return state.tabs.some(
        (tab) => tab.id === action.id && tab.kind === "cluster",
      )
        ? {
            ...state,
            tabs: state.tabs.map((tab) =>
              tab.id === action.id && tab.kind === "cluster"
                ? {
                    ...withoutLaunch(tab, action.target),
                    connection: action.connection,
                    target: action.target,
                    // If a different connection from before is chosen, the place viewed for the
                    // previous one is not used.
                    ...(tab.target &&
                    targetId(tab.target) !== targetId(action.target)
                      ? { search: null, view: "list" as const }
                      : {}),
                  }
                : tab,
            ),
          }
        : state
    case "reconnected":
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.kind === "cluster" && tab.connection?.id === action.connectionId
            ? {
                ...tab,
                connection: { ...tab.connection, version: action.version },
              }
            : tab,
        ),
      }
    case "remember": {
      const tab = state.tabs.find((tab) => tab.id === action.id)
      if (tab?.kind !== "cluster") return state
      const search = action.search ?? tab.search ?? null
      // If unchanged, neither re-render nor write settings.
      if (
        (tab.search ?? null) === search &&
        (tab.view ?? "list") === action.view
      )
        return state
      return {
        ...state,
        tabs: state.tabs.map((other) =>
          other === tab ? { ...tab, search, view: action.view } : other,
        ),
      }
    }
    case "restore":
      return restoreTabs(state, action.tabs, action.activeTab)
    case "forgetFingerprint":
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.id === action.id && tab.kind === "cluster" && tab.target
            ? { ...tab, target: { ...tab.target, fingerprint: null } }
            : tab,
        ),
      }
    case "changePasted": {
      const tab = state.tabs.find((tab) => tab.id === action.id)
      if (tab?.kind !== "cluster" || !tab.connection || !isPasted(tab)) {
        return state
      }
      const current = tab.pasted ?? emptyCluster(clusterKeyOf(tab.connection))
      const pasted = tidyCluster(action.change(current))
      // Do not re-render if a rebuilt array has the same contents (same as useSettings change for
      // saved clusters).
      if (JSON.stringify(pasted) === JSON.stringify(current)) return state
      return {
        ...state,
        tabs: state.tabs.map((other) =>
          other === tab ? { ...tab, pasted } : other,
        ),
      }
    }
  }
}

// Whether it is a pasted kubeconfig tab. Used to decide whether cluster values may be saved.
export function isPasted(tab: Tab): boolean {
  return tab.kind === "cluster" && tab.target?.source.kind === "text"
}

// Moves a tab to position to, clamped to the ends. For a missing tab or a move to the same position
// returns the same state (so reorder animation and announcements happen only when order changes).
// Selection and numbers are unchanged.
function moveTab(state: TabsState, id: string, to: number): TabsState {
  const from = state.tabs.findIndex((tab) => tab.id === id)
  if (from === -1) return state
  const at = Math.max(0, Math.min(to, state.tabs.length - 1))
  if (at === from) return state
  const tabs = state.tabs.filter((tab) => tab.id !== id)
  tabs.splice(at, 0, state.tabs[from])
  return { ...state, tabs }
}

// A copy of the tabs in opening order: by ID number (N of tab-N), with Global Settings last.
// Reordering does not change it, so it is used for tab content rendering order and the numbers
// added to same-named tabs.
export function openedOrder(tabs: Tab[]): Tab[] {
  const numberOf = (tab: Tab) =>
    tab.kind === "settings"
      ? Number.POSITIVE_INFINITY
      : Number(tab.id.slice("tab-".length))
  return [...tabs].sort((a, b) => numberOf(a) - numberOf(b))
}

// Whether still as started (one cluster tab without connection and no other tabs opened).
function untouched(state: TabsState): boolean {
  const [only] = state.tabs
  return (
    state.tabs.length === 1 &&
    only.kind === "cluster" &&
    only.connection === null &&
    state.nextNumber === 2
  )
}

// Replaces the freshly started tab with saved ones. If the user opened tabs before settings arrived
// (when the window showed first), their actions take priority and nothing is restored. IDs continue
// from the current number. With the same ID as the startup tab, its picker would not be recreated
// and would not start with the restored source.
function restoreTabs(
  state: TabsState,
  saved: SavedTab[],
  activeTab: number,
): TabsState {
  if (saved.length === 0 || !untouched(state)) return state
  const tabs: Tab[] = saved.map((tab, index) => ({
    kind: "cluster",
    id: `tab-${state.nextNumber + index}`,
    connection: null,
    target: tab.target,
    search: tab.search,
    view: tab.view,
  }))
  return {
    tabs,
    activeId: (tabs[activeTab] ?? tabs[0]).id,
    nextNumber: state.nextNumber + tabs.length,
  }
}

// The saved form. Only cluster tabs, in order. If the selected one is Global Settings, use the
// position of lastActive (the last selected cluster tab ID), or 0 if none.
export function savedTabs(
  state: TabsState,
  lastActive: string | null,
): { tabs: SavedTab[]; activeTab: number } {
  const clusters = state.tabs.filter((tab) => tab.kind === "cluster")
  const at = (id: string | null) => clusters.findIndex((tab) => tab.id === id)
  const active = at(state.activeId)
  const last = at(lastActive)
  return {
    tabs: clusters.map((tab) => ({
      target: tab.target ?? null,
      search: tab.search ?? null,
      view: tab.view ?? "list",
    })),
    activeTab: active !== -1 ? active : last !== -1 ? last : 0,
  }
}

// Name of a connected tab. label is the heading, full is the text shown on hover and in the port
// forward list.
export interface TabTitle {
  label: string
  full: string
}

// Returns names of connected tabs, keyed by tab ID. Headings shorten long EKS and GKE context names
// (the part identifying the cluster is at the end, so truncating the end makes them look the same).
// Connections with a chosen AWS profile add its name. Only when two or more tabs would have the
// same heading, add the API server host to heading and full text. The host is the API server read
// from kubeconfig at connect. If hosts match or cannot be read, add numbers. Numbers are decided by
// opening order (reordering does not change which tab gets which). Tabs whose shortened names
// coincide are told apart by the same rules.
export function tabTitles(tabs: Tab[]): Map<string, TabTitle> {
  const connected = openedOrder(tabs).flatMap((tab) =>
    tab.kind === "cluster" && tab.connection
      ? [
          {
            id: tab.id,
            ...namesOf(tab.connection.context, tab.target?.awsProfile ?? null),
            host: hostOf(tab.connection.server),
          },
        ]
      : [],
  )
  // The distinguishing mark is decided by the heading name and also added to the full text (so
  // heading and full text marks agree).
  const marks = distinguish(
    connected.map((tab) => tab.label),
    connected.map((tab) => tab.host),
  )
  return new Map(
    connected.map((tab, index) => [
      tab.id,
      {
        label: tab.label + marks[index],
        full: tab.full + marks[index],
      },
    ]),
  )
}

// A chosen AWS profile makes the same context a different user. Always added even with only one
// tab.
const namesOf = (context: string, awsProfile: string | null): TabTitle =>
  awsProfile === null
    ? { label: shortContextName(context), full: context }
    : {
        label: `${shortContextName(context)} (${awsProfile})`,
        full: `${context} (AWS profile ${awsProfile})`,
      }

const EKS_CONTEXT = /^arn:aws[a-z-]*:eks:[^:]+:[^:]+:cluster\/(.+)$/
const GKE_CONTEXT = /^gke_[^_]+_[^_]+_([^_]+)$/

// Extracts the cluster name from EKS (arn:aws:eks:<region>:<account>:cluster/<name>) and GKE
// (gke_<project>_<location>_<name>) context names. Other forms are returned as is.
export function shortContextName(context: string): string {
  return (
    EKS_CONTEXT.exec(context)?.[1] ?? GKE_CONTEXT.exec(context)?.[1] ?? context
  )
}

// The host or number mark added to names that appear twice or more. Numbers are the order among
// those with the same name and host.
function distinguish(names: string[], hosts: (string | null)[]): string[] {
  return names.map((name, index) => {
    const same = names.flatMap((other, at) => (other === name ? [at] : []))
    if (same.length === 1) return ""
    const host = hosts[index]
    const sameHost = same.filter((at) => hosts[at] === host)
    if (host && sameHost.length === 1) return ` (${host})`
    const number = sameHost.indexOf(index) + 1
    return host ? ` (${host}) #${number}` : ` #${number}`
  })
}

// Host and port of the API server URL. null if the URL cannot be read.
function hostOf(server: string): string | null {
  try {
    return new URL(server).host || null
  } catch {
    return null
  }
}

// Removes the terminal launch specification from a connected tab. Only when connected to exactly
// that target is namespace made the first search.
function withoutLaunch(
  { launch, ...tab }: Tab & { kind: "cluster" },
  target: ConnectionTarget,
): Tab & { kind: "cluster" } {
  return launch?.namespace && isLaunched(launch, target)
    ? { ...tab, search: launchSearch(launch.namespace) }
    : tab
}

function openTab(state: TabsState, launch?: LaunchRequest): TabsState {
  const id = `tab-${state.nextNumber}`
  return {
    tabs: [
      ...state.tabs,
      { kind: "cluster", id, connection: null, ...(launch && { launch }) },
    ],
    activeId: id,
    nextNumber: state.nextNumber + 1,
  }
}
