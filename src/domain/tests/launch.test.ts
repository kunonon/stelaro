import { expect, it } from "vitest"
import type { LaunchRequest } from "@/domain/launch"
import { parseQuery, scopedKind } from "@/domain/search-query"
import {
  type ConnectionTarget,
  initialTabs,
  type Tab,
  tabsReducer,
} from "@/domain/tabs"

const LAUNCH: LaunchRequest = {
  kubeconfig: null,
  context: "staging",
  namespace: "payments",
}
const target = (extra: Partial<ConnectionTarget> = {}): ConnectionTarget => ({
  source: { kind: "default" },
  context: "staging",
  fingerprint: null,
  awsProfile: null,
  ...extra,
})
const opened = (launch: LaunchRequest) =>
  tabsReducer(initialTabs(), { type: "openLaunch", launch, atStart: true })
// The search after connecting the passed tab to the chosen connection.
const searchAfter = (launch: LaunchRequest, chosen: ConnectionTarget) => {
  const state = opened(launch)
  const next = tabsReducer(state, {
    type: "connect",
    id: state.activeId,
    connection: { id: "c1", context: chosen.context, server: "https://a" },
    target: chosen,
  })
  const [tab] = next.tabs as (Tab & { kind: "cluster" })[]
  expect(tab.launch).toBeUndefined()
  return tab.search ?? null
}

it("a connection passed at launch replaces the first untouched tab", () => {
  const state = opened(LAUNCH)
  expect(state.tabs).toHaveLength(1)
  expect(state.tabs[0]).toMatchObject({ launch: LAUNCH, connection: null })
  expect(state.tabs[0].id).not.toBe("tab-1")
})

it("a connection passed while running is added, keeping the open tabs", () => {
  const state = tabsReducer(initialTabs(), {
    type: "openLaunch",
    launch: LAUNCH,
    atStart: false,
  })
  expect(state.tabs.map((tab) => tab.id)).toEqual(["tab-1", state.activeId])
})

it("starts filtered by namespace only when connected to the connection as passed", () => {
  const search = searchAfter(LAUNCH, target())
  expect(scopedKind(search ?? "")).toBe("pod")
  expect(JSON.stringify(parseQuery(search ?? ""))).toContain("payments")

  expect(searchAfter(LAUNCH, target({ context: "prod" }))).toBeNull()
  const file = { kind: "file", path: "/a:/b", seal: "s" } as const
  expect(searchAfter(LAUNCH, target({ source: file }))).toBeNull()
  expect(
    searchAfter({ ...LAUNCH, kubeconfig: "/a:/b" }, target({ source: file })),
  ).toBe(search)
  // If no context is written, it applies to the chosen one.
  expect(searchAfter({ ...LAUNCH, context: null }, target())).toBe(search)
  expect(searchAfter({ ...LAUNCH, namespace: null }, target())).toBeNull()
})
