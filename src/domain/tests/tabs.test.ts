import { expect, it } from "vitest"
import type { SavedCluster } from "@/domain/saved-cluster"
import {
  type ConnectionTarget,
  initialTabs,
  openedOrder,
  type SavedTab,
  SETTINGS_TAB_ID,
  savedSourceOf,
  savedTabs,
  shortContextName,
  type TabsAction,
  type TabsState,
  tabsReducer,
  tabTitles,
  targetId,
} from "@/domain/tabs"

const apply = (...actions: TabsAction[]): TabsState =>
  actions.reduce(tabsReducer, initialTabs())
const ids = (state: TabsState) => state.tabs.map((tab) => tab.id)
const TARGET: ConnectionTarget = {
  source: { kind: "default" },
  context: "dev",
  fingerprint: null,
  awsProfile: null,
}

it("at first there is one unconnected tab", () => {
  expect(initialTabs().tabs).toEqual([
    { kind: "cluster", id: "tab-1", connection: null },
  ])
  expect(initialTabs().activeId).toBe("tab-1")
})

it("opened tabs are added at the right end and selected", () => {
  const state = apply({ type: "open" }, { type: "open" })

  expect(ids(state)).toEqual(["tab-1", "tab-2", "tab-3"])
  expect(state.activeId).toBe("tab-3")
})

it("closing the selected tab selects the right neighbor, or the left if none", () => {
  const three = apply(
    { type: "open" },
    { type: "open" },
    { type: "select", id: "tab-2" },
  )

  const closedMiddle = tabsReducer(three, { type: "close", id: "tab-2" })
  expect(closedMiddle.activeId).toBe("tab-3")

  const closedLast = tabsReducer(closedMiddle, { type: "close", id: "tab-3" })
  expect(closedLast.activeId).toBe("tab-1")
})

it("closing an unselected tab does not change the selection", () => {
  const state = apply({ type: "open" }, { type: "close", id: "tab-1" })

  expect(ids(state)).toEqual(["tab-2"])
  expect(state.activeId).toBe("tab-2")
})

it("closing the last one opens a new tab, and IDs are not reused", () => {
  const state = apply({ type: "close", id: "tab-1" })

  expect(ids(state)).toEqual(["tab-2"])
  expect(state.activeId).toBe("tab-2")
})

it("connecting applies only to the given tab, holding the target to restore next launch", () => {
  const connection = {
    id: "c1",
    context: "dev",
    server: "https://dev.example.com",
  }
  const state = apply(
    { type: "open" },
    { type: "connect", id: "tab-1", connection, target: TARGET },
  )

  expect(state.tabs).toEqual([
    { kind: "cluster", id: "tab-1", connection, target: TARGET },
    { kind: "cluster", id: "tab-2", connection: null },
  ])
})

it("the settings tab gets no connection", () => {
  const connection = {
    id: "c1",
    context: "dev",
    server: "https://dev.example.com",
  }
  const state = apply({ type: "openSettings" })

  expect(
    tabsReducer(state, {
      type: "connect",
      id: SETTINGS_TAB_ID,
      connection,
      target: TARGET,
    }),
  ).toBe(state)
})

it("operations on nonexistent tabs are ignored", () => {
  const state = initialTabs()

  expect(tabsReducer(state, { type: "close", id: "tab-9" })).toBe(state)
  expect(tabsReducer(state, { type: "select", id: "tab-9" })).toBe(state)
  const connection = {
    id: "c1",
    context: "dev",
    server: "https://dev.example.com",
  }
  expect(
    tabsReducer(state, {
      type: "connect",
      id: "tab-9",
      connection,
      target: TARGET,
    }),
  ).toBe(state)
})

it("switching to the adjacent tab wraps around at the ends", () => {
  const state = apply({ type: "open" }, { type: "open" })
  expect(state.activeId).toBe("tab-3")

  const next = tabsReducer(state, { type: "selectAdjacent", step: 1 })
  expect(next.activeId).toBe("tab-1")
  expect(tabsReducer(next, { type: "selectAdjacent", step: -1 }).activeId).toBe(
    "tab-3",
  )
  expect(
    tabsReducer(state, { type: "selectAdjacent", step: -1 }).activeId,
  ).toBe("tab-2")
})

it("with one tab, switching to the adjacent one does nothing", () => {
  const state = initialTabs()

  expect(tabsReducer(state, { type: "selectAdjacent", step: 1 })).toBe(state)
})

it("only one settings tab opens at the right end, and is selected if already open", () => {
  const state = apply({ type: "openSettings" }, { type: "open" })
  expect(ids(state)).toEqual(["tab-1", SETTINGS_TAB_ID, "tab-2"])
  expect(state.activeId).toBe("tab-2")

  const again = tabsReducer(state, { type: "openSettings" })
  expect(ids(again)).toEqual(ids(state))
  expect(again.activeId).toBe(SETTINGS_TAB_ID)

  // Once closed, it can be opened again.
  const closed = tabsReducer(again, { type: "close", id: SETTINGS_TAB_ID })
  expect(ids(closed)).toEqual(["tab-1", "tab-2"])
  expect(ids(tabsReducer(closed, { type: "openSettings" }))).toContain(
    SETTINGS_TAB_ID,
  )
})

// Builds connected tabs from context and the API server URL the connection returned.
const connectedTabs = (...entries: [string, string][]): TabsState =>
  entries.reduce(
    (state, [context, server], index) =>
      tabsReducer(index === 0 ? state : tabsReducer(state, { type: "open" }), {
        type: "connect",
        id: `tab-${index + 1}`,
        connection: { id: `c${index}`, context, server },
        target: TARGET,
      }),
    initialTabs(),
  )
const titlesOf = (state: TabsState) => {
  const titles = tabTitles(state.tabs)
  return state.tabs.map((tab) => titles.get(tab.id))
}

it("EKS and GKE context names show only the cluster name as heading; unknown forms stay as is", () => {
  expect(
    shortContextName("arn:aws:eks:ap-northeast-1:123456789012:cluster/prod"),
  ).toBe("prod")
  expect(
    shortContextName("arn:aws-cn:eks:cn-north-1:123456789012:cluster/prod"),
  ).toBe("prod")
  expect(shortContextName("gke_my-project_asia-northeast1-a_stg")).toBe("stg")
  for (const name of [
    "kind-kind",
    "user@prod.ap-northeast-1.eksctl.io",
    "arn:aws:eks:ap-northeast-1:123456789012:cluster/",
    "gke_my-project_stg",
    "arn:aws:iam::123456789012:role/admin",
  ]) {
    expect(shortContextName(name)).toBe(name)
  }
})

it("without same-named tabs, the heading is the short name and the full text the context name", () => {
  const state = connectedTabs(
    ["arn:aws:eks:ap-northeast-1:123456789012:cluster/prod", ""],
    ["kind-kind", "https://127.0.0.1:52011"],
  )

  expect(titlesOf(state)).toEqual([
    {
      label: "prod",
      full: "arn:aws:eks:ap-northeast-1:123456789012:cluster/prod",
    },
    { label: "kind-kind", full: "kind-kind" },
  ])
})

it("tabs with a chosen AWS profile add its name even when alone, to tell same-context tabs apart", () => {
  const [first, ...rest] = connectedTabs(
    ["arn:aws:eks:ap-northeast-1:1:cluster/prod", "https://a"],
    ["arn:aws:eks:ap-northeast-1:1:cluster/prod", "https://a"],
  ).tabs
  if (first.kind !== "cluster") throw new Error("should be a cluster tab")
  const tabs = [
    { ...first, target: { ...TARGET, awsProfile: "admin" } },
    ...rest,
  ]
  const full = "arn:aws:eks:ap-northeast-1:1:cluster/prod"
  expect([...tabTitles(tabs).values()]).toEqual([
    { label: "prod (admin)", full: `${full} (AWS profile admin)` },
    { label: "prod", full },
  ])
})

it("with two or more same-named tabs, adds the API server host to heading and full text", () => {
  const state = connectedTabs(
    ["kind-kind", "https://127.0.0.1:52011"],
    ["kind-kind", "https://10.0.0.5:6443"],
    ["dev", "https://dev.example.com"],
  )

  expect(titlesOf(state)).toEqual([
    {
      label: "kind-kind (127.0.0.1:52011)",
      full: "kind-kind (127.0.0.1:52011)",
    },
    { label: "kind-kind (10.0.0.5:6443)", full: "kind-kind (10.0.0.5:6443)" },
    { label: "dev", full: "dev" },
  ])
})

it("if hosts also match or URLs are unreadable, adds open-order numbers, dropped once only one remains", () => {
  const state = connectedTabs(
    ["kind-kind", "https://10.0.0.5:6443"],
    ["kind-kind", "https://10.0.0.5:6443"],
    ["dev", ""],
    ["dev", "not a url"],
  )

  expect(titlesOf(state).map((title) => title?.label)).toEqual([
    "kind-kind (10.0.0.5:6443) #1",
    "kind-kind (10.0.0.5:6443) #2",
    "dev #1",
    "dev #2",
  ])
  const closed = tabsReducer(state, { type: "close", id: "tab-2" })
  expect(titlesOf(closed).map((title) => title?.label)).toEqual([
    "kind-kind",
    "dev #1",
    "dev #2",
  ])
})

it("tabs whose shortened names coincide add the same host to heading and full text", () => {
  const state = connectedTabs(
    [
      "arn:aws:eks:ap-northeast-1:123456789012:cluster/prod",
      "https://aaa.gr7.ap-northeast-1.eks.amazonaws.com",
    ],
    [
      "arn:aws:eks:us-east-1:123456789012:cluster/prod",
      "https://bbb.gr7.us-east-1.eks.amazonaws.com",
    ],
  )

  expect(titlesOf(state)).toEqual([
    {
      label: "prod (aaa.gr7.ap-northeast-1.eks.amazonaws.com)",
      full: "arn:aws:eks:ap-northeast-1:123456789012:cluster/prod (aaa.gr7.ap-northeast-1.eks.amazonaws.com)",
    },
    {
      label: "prod (bbb.gr7.us-east-1.eks.amazonaws.com)",
      full: "arn:aws:eks:us-east-1:123456789012:cluster/prod (bbb.gr7.us-east-1.eks.amazonaws.com)",
    },
  ])
})

it("numbers on tabs with the same heading agree between heading and full text", () => {
  const arn = "arn:aws:eks:ap-northeast-1:123456789012:cluster/prod"
  const state = connectedTabs(["prod", ""], [arn, ""], [arn, ""])

  expect(titlesOf(state)).toEqual([
    { label: "prod #1", full: "prod #1" },
    { label: "prod #2", full: `${arn} #2` },
    { label: "prod #3", full: `${arn} #3` },
  ])
})

it("unconnected and settings tabs get no names and do not count for telling apart", () => {
  const state = tabsReducer(
    tabsReducer(connectedTabs(["dev", "https://dev.example.com"]), {
      type: "open",
    }),
    { type: "openSettings" },
  )

  expect(titlesOf(state)).toEqual([
    { label: "dev", full: "dev" },
    undefined,
    undefined,
  ])
})

const PROD: ConnectionTarget = {
  source: { kind: "file", path: "/home/me/.kube/prod", seal: "cd34" },
  context: "prod",
  fingerprint: "ab12",
  awsProfile: null,
}
// A tab that remembers no search or view.
const savedTab = (target: ConnectionTarget | null): SavedTab => ({
  target,
  search: null,
  view: "list",
})
const SAVED: SavedTab[] = [
  savedTab(TARGET),
  { target: PROD, search: "status=Error", view: "map" },
]

it("restore applies only to the freshly started state, numbering IDs on from the current number", () => {
  const restored = tabsReducer(initialTabs(), {
    type: "restore",
    tabs: SAVED,
    activeTab: 1,
  })
  expect(restored).toEqual({
    tabs: [
      { kind: "cluster", id: "tab-2", connection: null, ...SAVED[0] },
      { kind: "cluster", id: "tab-3", connection: null, ...SAVED[1] },
    ],
    activeId: "tab-3",
    nextNumber: 4,
  })
  // Tabs opened after restoring continue the numbering.
  expect(tabsReducer(restored, { type: "open" }).activeId).toBe("tab-4")
})

it("restore does nothing if saved tabs are empty, and does not restore if the user touched tabs first", () => {
  const initial = initialTabs()
  expect(
    tabsReducer(initial, { type: "restore", tabs: [], activeTab: 0 }),
  ).toBe(initial)
  const restore = { type: "restore", tabs: SAVED, activeTab: 0 } as const
  const opened = apply({ type: "open" }, { type: "close", id: "tab-2" })
  expect(tabsReducer(opened, restore)).toBe(opened)
  const settings = apply({ type: "openSettings" })
  expect(tabsReducer(settings, restore)).toBe(settings)
  const connected = apply({
    type: "connect",
    id: "tab-1",
    connection: { id: "c1", context: "dev", server: "https://dev" },
    target: TARGET,
  })
  expect(tabsReducer(connected, restore)).toBe(connected)
})

it("savedTabs lists only cluster tabs; if settings is selected, uses the last selected cluster tab", () => {
  const restored = tabsReducer(initialTabs(), {
    type: "restore",
    tabs: SAVED,
    activeTab: 0,
  })
  const withSettings = tabsReducer(tabsReducer(restored, { type: "open" }), {
    type: "openSettings",
  })
  expect(savedTabs(withSettings, "tab-3")).toEqual({
    tabs: [...SAVED, savedTab(null)],
    activeTab: 1,
  })
  // 0 if the last selected tab is not found.
  expect(savedTabs(withSettings, "tab-9").activeTab).toBe(0)
  expect(savedTabs(withSettings, null).activeTab).toBe(0)
  // If the selected one is a cluster tab, its position.
  expect(savedTabs(restored, null)).toEqual({ tabs: SAVED, activeTab: 0 })
})

it("savedSourceOf builds only from allowed fields (kind, path, seal), not pasted bodies or others", () => {
  expect(savedSourceOf({ kind: "text", text: "secret" }, "seal")).toEqual({
    kind: "text",
  })
  // Drop even if extra fields outside the type are attached.
  const file = { kind: "file", path: "/k", text: "secret", token: "t" } as const
  expect(savedSourceOf(file, "cd34")).toEqual({
    kind: "file",
    path: "/k",
    seal: "cd34",
  })
  expect(savedSourceOf({ kind: "file", path: "/k" }, null)).toEqual({
    kind: "file",
    path: "/k",
    seal: null,
  })
  const fromDefault = { kind: "default", path: "/elsewhere" } as const
  expect(savedSourceOf(fromDefault, "cd34")).toEqual({ kind: "default" })
})

it("forgetFingerprint removes only the fingerprint from the tab's target to restore", () => {
  const restored = tabsReducer(initialTabs(), {
    type: "restore",
    tabs: SAVED,
    activeTab: 0,
  })
  const forgotten = tabsReducer(restored, {
    type: "forgetFingerprint",
    id: "tab-3",
  })
  expect(savedTabs(forgotten, null).tabs).toEqual([
    SAVED[0],
    { ...SAVED[1], target: { ...PROD, fingerprint: null } },
  ])
  // Nothing is done for tabs without a connection to restore or nonexistent tabs.
  const opened = tabsReducer(forgotten, { type: "open" })
  expect(
    savedTabs(
      tabsReducer(opened, { type: "forgetFingerprint", id: "tab-4" }),
      null,
    ).tabs[2],
  ).toEqual(savedTab(null))
  expect(
    tabsReducer(opened, { type: "forgetFingerprint", id: "tab-9" }).tabs,
  ).toEqual(opened.tabs)
})

it("move moves a tab to a position without changing selection or numbers, clamping to the ends", () => {
  const state = apply({ type: "open" }, { type: "open" })

  const moved = tabsReducer(state, { type: "move", id: "tab-3", to: 0 })
  expect(ids(moved)).toEqual(["tab-3", "tab-1", "tab-2"])
  expect(moved.activeId).toBe(state.activeId)
  expect(moved.nextNumber).toBe(state.nextNumber)

  expect(ids(tabsReducer(state, { type: "move", id: "tab-1", to: 9 }))).toEqual(
    ["tab-2", "tab-3", "tab-1"],
  )
  expect(
    ids(tabsReducer(state, { type: "move", id: "tab-3", to: -4 })),
  ).toEqual(["tab-3", "tab-1", "tab-2"])
})

it("move returns the same state for a missing tab or a move to the same position", () => {
  const state = apply({ type: "open" })

  expect(tabsReducer(state, { type: "move", id: "tab-9", to: 0 })).toBe(state)
  expect(tabsReducer(state, { type: "move", id: "tab-2", to: 1 })).toBe(state)
  expect(tabsReducer(state, { type: "move", id: "tab-2", to: 5 })).toBe(state)
})

it("move can also move the Global Settings tab", () => {
  const state = apply({ type: "open" }, { type: "openSettings" })

  expect(
    ids(tabsReducer(state, { type: "move", id: SETTINGS_TAB_ID, to: 0 })),
  ).toEqual([SETTINGS_TAB_ID, "tab-1", "tab-2"])
})

it("moveAdjacent moves the selected tab to a neighbor, not at the ends (no wrapping)", () => {
  const state = apply({ type: "open" }, { type: "open" })

  const left = tabsReducer(state, { type: "moveAdjacent", step: -1 })
  expect(ids(left)).toEqual(["tab-1", "tab-3", "tab-2"])
  expect(left.activeId).toBe("tab-3")
  const twice = tabsReducer(left, { type: "moveAdjacent", step: -1 })
  expect(ids(twice)).toEqual(["tab-3", "tab-1", "tab-2"])

  expect(tabsReducer(twice, { type: "moveAdjacent", step: -1 })).toBe(twice)
  expect(tabsReducer(state, { type: "moveAdjacent", step: 1 })).toBe(state)
  const single = initialTabs()
  expect(tabsReducer(single, { type: "moveAdjacent", step: 1 })).toBe(single)
})

it("savedTabs after reordering returns the new order and the selected tab's new position", () => {
  const state = apply(
    { type: "open" },
    { type: "open" },
    { type: "select", id: "tab-1" },
    { type: "move", id: "tab-1", to: 2 },
  )

  expect(savedTabs(state, null).activeTab).toBe(2)
  // The Global Settings tab position is not saved, so moving only it does not change the saved
  // form.
  const settings = tabsReducer(state, { type: "openSettings" })
  const movedSettings = tabsReducer(settings, {
    type: "move",
    id: SETTINGS_TAB_ID,
    to: 0,
  })
  expect(savedTabs(movedSettings, "tab-1")).toEqual(
    savedTabs(settings, "tab-1"),
  )
})

it("openedOrder lists in opening order regardless of reordering, with Global Settings last", () => {
  const state = apply(
    { type: "open" },
    { type: "openSettings" },
    { type: "open" },
    { type: "move", id: "tab-3", to: 0 },
    { type: "move", id: "tab-1", to: 3 },
  )
  expect(ids(state)).toEqual(["tab-3", "tab-2", SETTINGS_TAB_ID, "tab-1"])
  expect(openedOrder(state.tabs).map((tab) => tab.id)).toEqual([
    "tab-1",
    "tab-2",
    "tab-3",
    SETTINGS_TAB_ID,
  ])
  // Returns a copy, leaving the original array unchanged.
  expect(ids(state)).toEqual(["tab-3", "tab-2", SETTINGS_TAB_ID, "tab-1"])
})

it("swapping tabs with the same name and host does not change each tab's number", () => {
  const state = connectedTabs(
    ["dev", "https://10.0.0.5:6443"],
    ["dev", "https://10.0.0.5:6443"],
  )
  const before = tabTitles(state.tabs)
  const swapped = tabsReducer(state, { type: "move", id: "tab-2", to: 0 })
  const after = tabTitles(swapped.tabs)

  expect(after.get("tab-1")?.label).toBe("dev (10.0.0.5:6443) #1")
  expect(after.get("tab-2")?.label).toBe("dev (10.0.0.5:6443) #2")
  expect(after).toEqual(before)
})

it("targetId treats targets differing only in fingerprint and seal as the same, splitting by source, context and AWS profile", () => {
  const same: ConnectionTarget = {
    ...PROD,
    source: { kind: "file", path: "/home/me/.kube/prod", seal: null },
    fingerprint: "other",
  }
  expect(targetId(same)).toBe(targetId(PROD))
  const wsl = (
    distribution: string,
    path: string | null,
  ): ConnectionTarget => ({
    ...PROD,
    source: { kind: "wsl", distribution, path, seal: null },
  })
  const different = [
    PROD,
    { ...PROD, context: "dev" },
    { ...PROD, awsProfile: "admin" },
    { ...PROD, source: { kind: "default" } as const },
    {
      ...PROD,
      source: { kind: "file", path: "/other", seal: "cd34" } as const,
    },
    wsl("Ubuntu", null),
    wsl("Debian", null),
    wsl("Ubuntu", "/home/me/.kube/prod"),
  ]
  expect(new Set(different.map(targetId)).size).toBe(different.length)
})

const PASTED: ConnectionTarget = { ...TARGET, source: { kind: "text" } }
const connected = (target: ConnectionTarget) =>
  apply({
    type: "connect",
    id: "tab-1",
    connection: { id: "c1", context: "dev", server: "https://dev" },
    target,
  })
const seen =
  (namespace: string) =>
  (current: SavedCluster): SavedCluster => ({
    ...current,
    namespaces: [namespace, ...current.namespaces],
  })

it("changePasted holds pasted tabs' cluster values built from empty, not in the saved form", () => {
  const state = connected(PASTED)
  const once = tabsReducer(state, {
    type: "changePasted",
    id: "tab-1",
    change: seen("a"),
  })
  const twice = tabsReducer(once, {
    type: "changePasted",
    id: "tab-1",
    change: (current) => seen("a")(seen("b")(current)),
  })
  expect(twice.tabs[0]).toMatchObject({
    pasted: {
      context: "dev",
      server: "https://dev",
      mark: null,
      // Duplicates are removed keeping the newer one.
      namespaces: ["a", "b"],
    },
  })
  expect(savedTabs(twice, null)).toEqual(savedTabs(state, null))
  // Disappears together when closed.
  expect(
    JSON.stringify(tabsReducer(twice, { type: "close", id: "tab-1" })),
  ).not.toContain("pasted")
})

it("changePasted returns the same state for unchanged values, non-pasted, unconnected or missing tabs", () => {
  const pasted = connected(PASTED)
  const action = {
    type: "changePasted",
    id: "tab-1",
    change: seen("a"),
  } as const
  expect(tabsReducer(pasted, { ...action, change: (current) => current })).toBe(
    pasted,
  )
  // The array is only rebuilt; the contents are the same.
  const once = tabsReducer(pasted, action)
  expect(once).not.toBe(pasted)
  expect(tabsReducer(once, action)).toBe(once)
  expect(tabsReducer(pasted, { ...action, id: "tab-9" })).toBe(pasted)
  const byDefault = connected(TARGET)
  expect(tabsReducer(byDefault, action)).toBe(byDefault)
  const restored = tabsReducer(initialTabs(), {
    type: "restore",
    tabs: [savedTab(PASTED)],
    activeTab: 0,
  })
  expect(tabsReducer(restored, { ...action, id: "tab-2" })).toBe(restored)
})

it("the viewed place is remembered only when changed, keeping the previous one for unremembered text", () => {
  const first = apply()
  const connected = tabsReducer(first, {
    type: "connect",
    id: first.tabs[0].id,
    connection: { id: "c1", context: "dev", server: "https://dev" },
    target: TARGET,
  })
  const id = connected.tabs[0].id
  const remembered = tabsReducer(connected, {
    type: "remember",
    id,
    search: "kind=Pod ",
    view: "map",
  })
  expect(savedTabs(remembered, id).tabs[0]).toMatchObject({
    search: "kind=Pod ",
    view: "map",
  })
  expect(
    tabsReducer(remembered, {
      type: "remember",
      id,
      search: null,
      view: "map",
    }),
  ).toBe(remembered)

  // Stays on reconnecting to the same cluster, and is discarded for another cluster.
  const again = (context: string) =>
    savedTabs(
      tabsReducer(remembered, {
        type: "connect",
        id,
        connection: { id: "c2", context, server: "https://dev" },
        target: { ...TARGET, context },
      }),
      id,
    ).tabs[0]
  expect(again("dev")).toMatchObject({ search: "kind=Pod ", view: "map" })
  expect(again("prod")).toMatchObject({ search: null, view: "list" })
})
