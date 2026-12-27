import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useSavedClusters } from "@/adapter/in/hooks/useSavedClusters"
import { useSettings } from "@/adapter/in/hooks/useSettings"
import { useTabs } from "@/adapter/in/hooks/useTabs"
import type { SavedCluster } from "@/domain/saved-cluster"
import { DEFAULT_SETTINGS, type Settings } from "@/domain/settings"
import type { SavedSource } from "@/domain/tabs"

afterEach(cleanup)

// Renders with the real settings and tab hooks combined. Saved settings remain in saved.
async function renderClusters() {
  const saved: Settings[] = []
  const store = {
    load: async () => DEFAULT_SETTINGS,
    save: async (settings: Settings) => {
      saved.push(settings)
    },
    reset: async () => null,
    filePath: async () => "",
  }
  const desktop = { revealPath: async () => {} }
  const api = {
    disconnect: async () => {},
    reconnect: async () => ({
      certificate: null,
      version: { gitVersion: "v1.34.0", major: "1", minor: "34" },
    }),
    watchUnauthorized: async () => () => {},
  }
  const guard = { hasLoss: () => false, ask: () => {} }
  const { result } = renderHook(() => {
    const settings = useSettings(store, desktop)
    const tabs = useTabs(api, guard)
    return { tabs, clusters: useSavedClusters(settings, tabs) }
  })
  await act(async () => {})
  return {
    saved,
    tab: () => result.current.tabs.tabs[0],
    connect: (source: SavedSource) =>
      act(() =>
        result.current.tabs.connectTab(
          "tab-1",
          { id: "c1", context: "dev", server: "https://dev" },
          { source, context: "dev", fingerprint: null, awsProfile: null },
        ),
      ),
    of: () => result.current.clusters.of(result.current.tabs.tabs[0]),
    update: (change: (current: SavedCluster) => SavedCluster) =>
      act(async () =>
        result.current.clusters.update(result.current.tabs.tabs[0], change),
      ),
  }
}

const mark = (current: SavedCluster): SavedCluster => ({
  ...current,
  mark: { name: "Dev", color: "teal" },
})

it("a tab not connected has no values, and trying to change them writes nothing", async () => {
  const view = await renderClusters()
  expect(view.of()).toBeNull()
  await view.update(mark)
  expect(view.of()).toBeNull()
  expect(view.saved).toEqual([])
})

it("saves per-target values to settings, writes nothing if unchanged, and removes them once all are empty", async () => {
  const view = await renderClusters()
  view.connect({ kind: "default" })
  expect(view.of()).toMatchObject({ context: "dev", mark: null })

  await view.update(mark)
  await view.update(mark)
  await view.update((current) => current)
  expect(view.saved).toHaveLength(1)
  expect(view.saved[0].clusters).toEqual([view.of()])
  expect(view.of()).toMatchObject({
    context: "dev",
    server: "https://dev",
    mark: { name: "Dev", color: "teal" },
  })

  await view.update((current) => ({ ...current, mark: null }))
  expect(view.saved[1].clusters).toEqual([])
  expect(view.of()?.mark).toBeNull()
})

it("holds values of a pasted kubeconfig tab in the tab without saving them to settings", async () => {
  const view = await renderClusters()
  view.connect({ kind: "text" })
  expect(view.of()).toMatchObject({ context: "dev", mark: null })

  await view.update(mark)
  expect(view.of()?.mark).toEqual({ name: "Dev", color: "teal" })
  expect(view.saved).toEqual([])
})
