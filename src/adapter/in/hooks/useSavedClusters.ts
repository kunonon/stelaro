import type { useSettings } from "@/adapter/in/hooks/useSettings"
import type { useTabs } from "@/adapter/in/hooks/useTabs"
import {
  clusterIn,
  clusterKeyOf,
  emptyCluster,
  type SavedCluster,
  withCluster,
} from "@/domain/saved-cluster"
import { isPasted, type Tab } from "@/domain/tabs"

// Reads and writes per-target values (marker, namespace, port forwards and so on) from connected
// tabs. Targets of pasted kubeconfigs are not saved to the settings file; the tab holds them. That
// branching is only here, so that each per-target feature does not decide it on its own.
export function useSavedClusters(
  settings: Pick<ReturnType<typeof useSettings>, "settings" | "change">,
  tabs: Pick<ReturnType<typeof useTabs>, "changePasted">,
) {
  return {
    // Values of that tab's connection target. null if not connected.
    of: (tab: Tab): SavedCluster | null => {
      if (tab.kind !== "cluster" || !tab.connection) return null
      const key = clusterKeyOf(tab.connection)
      return isPasted(tab)
        ? (tab.pasted ?? emptyCluster(key))
        : clusterIn(settings.settings.clusters, key)
    },
    // Changes values of that tab's connection target. If change returns the received value as is,
    // nothing is written. Does nothing if not connected.
    update: (tab: Tab, change: (current: SavedCluster) => SavedCluster) => {
      if (!tab.connection) return
      if (isPasted(tab)) {
        tabs.changePasted(tab.id, change)
        return
      }
      const key = clusterKeyOf(tab.connection)
      void settings.change(({ clusters }) => ({
        clusters: withCluster(clusters, key, change),
      }))
    },
  }
}
