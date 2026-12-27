import { useSavedClusters } from "@/adapter/in/hooks/useSavedClusters"
import type { useSettings } from "@/adapter/in/hooks/useSettings"
import type { useTabs } from "@/adapter/in/hooks/useTabs"
import { type TemporaryPod, withReadNamespaces } from "@/domain/saved-cluster"
import type { SavedSearch } from "@/domain/settings"
import type { Tab, TabView } from "@/domain/tabs"

// What a connected tab remembers. Passes what is kept in the settings file and what the tab holds
// as one.
export function useTabMemory(
  settings: Pick<ReturnType<typeof useSettings>, "settings" | "change">,
  tabs: Pick<ReturnType<typeof useTabs>, "changePasted" | "remember">,
) {
  const clusters = useSavedClusters(settings, tabs)
  return (tab: Tab & { kind: "cluster" }) => ({
    // Search text viewed at the previous launch (null if not remembered) and view.
    place: { search: tab.search ?? null, view: tab.view ?? "list" },
    remember: (search: string | null, view: TabView) =>
      tabs.remember(tab.id, search, view),
    savedSearches: settings.settings.savedSearches,
    changeSavedSearches: (make: (current: SavedSearch[]) => SavedSearch[]) =>
      void settings.change(({ savedSearches }) => ({
        savedSearches: make(savedSearches),
      })),
    pinnedKinds: settings.settings.pinnedKinds,
    setPinnedKinds: (pinnedKinds: string[]) =>
      void settings.change(() => ({ pinnedKinds })),
    collapsedCategories: settings.settings.collapsedCategories,
    setCollapsedCategories: (collapsedCategories: string[]) =>
      void settings.change(() => ({ collapsedCategories })),
    // Images used for Debug. The first is the default.
    debugImages: settings.settings.debugImages,
    // Links to external pages.
    links: settings.settings.links,
    // Namespaces where rows could be read before. Those of pasted kubeconfigs are held only until
    // the tab is closed.
    usedNamespaces: clusters.of(tab)?.namespaces ?? [],
    addUsedNamespaces: (names: readonly string[]) =>
      clusters.update(tab, (current) => withReadNamespaces(current, names)),
    // Pods created by this app whose disappearance has not been confirmed. Those of pasted
    // kubeconfigs are held only until the tab is closed.
    temporaryPods: clusters.of(tab)?.temporaryPods ?? [],
    changeTemporaryPods: (make: (current: TemporaryPod[]) => TemporaryPod[]) =>
      clusters.update(tab, (current) => {
        const temporaryPods = make(current.temporaryPods)
        return temporaryPods === current.temporaryPods
          ? current
          : { ...current, temporaryPods }
      }),
  })
}

export type TabMemory = ReturnType<ReturnType<typeof useTabMemory>>
