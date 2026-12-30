import { act, cleanup, renderHook } from "@testing-library/react"
import { createElement, type ReactNode, useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import {
  PortForwardsContext,
  usePortForwards,
} from "@/adapter/in/hooks/usePortForwards"
import {
  ForwardPlacesContext,
  forwardPlacesOf,
  useSavedForwards,
} from "@/adapter/in/hooks/useSavedForwards"
import type {
  ForwardRequest,
  PortForward,
  StartOutcome,
} from "@/domain/port-forward"
import { emptyCluster, type SavedCluster } from "@/domain/saved-cluster"
import type { Tab } from "@/domain/tabs"

afterEach(cleanup)

const grafana = (localPort: number | null = 3000): ForwardRequest => ({
  namespace: "default",
  target: { kind: "/Service", name: "grafana" },
  port: 3000,
  localPort,
})
const tab = (id: string, context: string, connectionId: string): Tab =>
  ({
    kind: "cluster",
    id,
    connection: { id: connectionId, context, server: `https://${context}` },
  }) as Tab
const running = (
  connectionId: string,
  localPort: number,
  extra: Partial<PortForward> = {},
): PortForward => ({
  ...grafana(),
  id: localPort,
  connectionId,
  pod: "grafana-0",
  localPort,
  tcpConnections: 0,
  error: null,
  failures: 0,
  lastFailure: null,
  ...extra,
})

function show(
  tabs: Tab[],
  saved: Record<string, ForwardRequest[]>,
  {
    activeId = tabs[0].id,
    forwards = [] as PortForward[],
    only,
  }: {
    activeId?: string
    forwards?: PortForward[]
    only?: Parameters<typeof useSavedForwards>[1]
  } = {},
) {
  const api = {
    startPortForward: vi.fn(
      async (
        connectionId: string,
        request: ForwardRequest,
      ): Promise<StartOutcome> => ({
        kind: "started",
        forward: running(connectionId, request.localPort ?? 40000),
      }),
    ),
    stopPortForward: vi.fn(async () => {}),
  }
  // Stand-in for clusters in settings. The key is context.
  const store: { current: Record<string, ForwardRequest[]> } = {
    current: saved,
  }
  const wrapper = ({ children }: { children: ReactNode }) => {
    const [, redraw] = useState(0)
    const clusterOf = (tab: Tab): SavedCluster | null =>
      tab.connection && {
        ...emptyCluster(tab.connection),
        forwards: store.current[tab.connection.context] ?? [],
      }
    const places = forwardPlacesOf(tabs, activeId, {
      saved: {
        of: clusterOf,
        update: (tab, change) => {
          const current = clusterOf(tab)
          if (!current) return
          store.current = {
            ...store.current,
            [current.context]: change(current).forwards,
          }
          redraw((count) => count + 1)
        },
      },
      known: [],
      nameOf: (connectionId) =>
        tabs.find(({ connection }) => connection?.id === connectionId)
          ?.connection?.context ?? connectionId,
    })
    return createElement(
      ForwardPlacesContext,
      { value: places },
      createElement(
        PortForwardsContext,
        { value: { forwards, error: "" } },
        children,
      ),
    )
  }
  const desktop = { openUrl: vi.fn(async () => {}) }
  const { result } = renderHook(
    () => useSavedForwards(usePortForwards(api, desktop), only),
    { wrapper },
  )
  return { api, store, view: () => result.current }
}

it("does not mix reasons and running markers even when the same target and port are saved in 2 clusters", async () => {
  const { api, view } = show(
    [tab("t1", "staging", "c1"), tab("t2", "production", "c2")],
    { staging: [grafana()], production: [grafana()] },
    { forwards: [running("c1", 3000)] },
  )
  expect(view().rows.map(({ cluster, running }) => [cluster, running])).toEqual(
    [
      ["staging", 3000],
      ["production", null],
    ],
  )
  api.startPortForward.mockResolvedValueOnce({
    kind: "portInUse",
    localPort: 3000,
  })
  await act(async () => view().onStartAll())
  // Does not start ones already running.
  expect(api.startPortForward).toHaveBeenCalledExactlyOnceWith("c2", grafana())
  expect(view().rows.map(({ error }) => error)).toEqual([
    "",
    "Local port 3000 is used by the forward to svc/grafana:3000 in staging.",
  ])
})

it("with 2 tabs of the same cluster, shows one set, starts with the selected tab's connection, and checks both for running", async () => {
  const tabs = [tab("t1", "staging", "c1"), tab("t2", "staging", "c2")]
  const saved = { staging: [grafana(), { ...grafana(9090), port: 9090 }] }
  const { api, view } = show(tabs, saved, {
    activeId: "t2",
    // Even if it differs from the saved port, shows the port as running.
    forwards: [running("c1", 40001)],
  })
  expect(view().rows.map(({ running }) => running)).toEqual([40001, null])
  await act(async () => view().onStartAll())
  expect(api.startPortForward).toHaveBeenCalledExactlyOnceWith("c2", {
    ...grafana(9090),
    port: 9090,
  })

  // If another tab is selected, starts with the first tab.
  const other = show([...tabs, tab("t3", "production", "c3")], saved, {
    activeId: "t3",
  })
  await act(async () => other.view().rows[0].onStart())
  expect(other.api.startPortForward).toHaveBeenCalledWith("c1", grafana())
})

it("starting all shows reasons only on rows that could not start, and starts the rest", async () => {
  const names = ["a", "b", "c"].map((name, at) => ({
    ...grafana(4000 + at),
    target: { kind: "/Service", name },
  }))
  const { api, view } = show([tab("t1", "staging", "c1")], { staging: names })
  api.startPortForward.mockImplementation(async (connectionId, request) =>
    request.target.name === "b"
      ? { kind: "failed", error: "service b does not exist" }
      : { kind: "started", forward: running(connectionId, 1) },
  )
  await act(async () => view().onStartAll())
  expect(api.startPortForward).toHaveBeenCalledTimes(3)
  expect(view().rows.map(({ error }) => error)).toEqual([
    "",
    "Service b does not exist",
    "",
  ])
})

it("saves with the current port, replaces the same port of the same target, and removes when excluded", () => {
  const { store, view } = show(
    [tab("t1", "staging", "c1")],
    { staging: [grafana()] },
    {
      only: {
        connectionId: "c1",
        namespace: "default",
        target: { kind: "/Service", name: "grafana" },
      },
    },
  )
  const moved = running("c1", 40001)
  expect(view().isSaved(running("c1", 3000))).toBe(true)
  expect(view().isSaved(moved)).toBe(false)
  act(() => view().save(moved))
  // Only the target and port are written to settings.
  expect(store.current.staging).toEqual([grafana(40001)])
  expect(view().isSaved(moved)).toBe(true)
  // Only that target's entries are shown in the Ports tab.
  act(() =>
    view().save(
      running("c1", 1, { target: { kind: "/Service", name: "other" } }),
    ),
  )
  expect(store.current.staging).toHaveLength(2)
  expect(view().rows).toHaveLength(1)
  act(() => view().rows[0].onRemove())
  expect(view().rows).toHaveLength(0)
  expect(store.current.staging).toHaveLength(1)
})

it("shows a forward started in another tab of the same cluster in both saved rows and running forwards", () => {
  const { target, namespace } = grafana()
  const here = running("c1", 3000)
  const { view } = show(
    [
      tab("t1", "staging", "c1"),
      tab("t2", "staging", "c2"),
      tab("t3", "production", "c3"),
    ],
    { staging: [grafana()] },
    {
      forwards: [
        here,
        running("c3", 3001),
        running("c1", 3002, { namespace: "other" }),
      ],
      only: { connectionId: "c2", namespace, target },
    },
  )
  expect(view().rows.map(({ running }) => running)).toEqual([3000])
  expect(view().active).toEqual([here])
})

it("shows the saved port as the running one when 2 forwards of the same port of the same target are running", () => {
  const { view } = show(
    [tab("t1", "dev", "c1")],
    { dev: [grafana(3000)] },
    { forwards: [running("c1", 40001), running("c1", 3000)] },
  )
  expect(view().rows[0].running).toBe(3000)
})
