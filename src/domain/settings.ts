import { DEFAULT_ROW_DENSITY, type RowDensity } from "@/domain/resource"
import {
  clusterId,
  firstOf,
  isEmptyCluster,
  type SavedCluster,
  tidyCluster,
  uniqueBy,
} from "@/domain/saved-cluster"
import { type ConnectionTarget, type SavedTab, targetId } from "@/domain/tabs"

// The window position and size. Position is the outer frame's top left and size is the inner size,
// both in physical pixels. When maximized, x to height hold the size before maximizing.
export interface SavedWindow {
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
}

// Color scheme setting. system follows the OS color scheme.
export type Theme = "system" | "light" | "dark"

// Values that can be saved in settings. UI options are ordered this way. UI names live in
// ThemeSelect.
export const THEMES: readonly Theme[] = ["system", "light", "dark"]

// The color scheme actually used.
export type ColorScheme = "dark" | "light"

// Decides the color scheme from the setting and whether the OS is dark.
export function colorSchemeOf(theme: Theme, systemDark: boolean): ColorScheme {
  if (theme === "system") return systemDark ? "dark" : "light"
  return theme
}

export function isTheme(value: unknown): value is Theme {
  return THEMES.some((theme) => theme === value)
}

// The time shown at the start of log lines. local is the machine's time zone.
export const LOG_TIMES = ["off", "local", "utc"] as const
export type LogTime = (typeof LOG_TIMES)[number]

// Log view. Whether to stick to the end (follow) is not held, since each open starts by following.
export interface SavedLogView {
  timestamps: LogTime
  wrap: boolean
  separators: boolean
  podNames: boolean
}

// A search saved with a name.
export interface SavedSearch {
  name: string
  query: string
}

// External pages opened from resources. kinds are "group/kind" ("apps/Deployment"; core is "/Pod"),
// unlike pinnedKinds "group/plural". contexts are context names. An empty list means "all" for
// both.
export interface SavedLink {
  label: string
  kinds: string[]
  contexts: string[]
  // An http or https URL template.
  url: string
}

// The range read as overall zoom (percent). A guard so hand-written values cannot make the UI
// unusable; UI options may be narrower.
export const ZOOM_MIN = 25
export const ZOOM_MAX = 500

export const RECENT_TARGETS_LIMIT = 5

// Per-user settings, saved in a settings file (JSON). When adding fields or changing the shape, add
// a migration step to adapter/out/migrations.ts.
export interface Settings {
  theme: Theme
  rowDensity: RowDensity
  // Whether to hide the console window when launching exec auth plugins (kubelogin, aws and so on).
  // A window opens only on Windows, so it has no effect on other OSes, but every OS holds it to
  // keep values written on Windows.
  hideConsoleWindows: boolean
  // Columns shown per kind in lists. Column names in display order. The key is kindKey (/v1/pods
  // and so on). Kinds without a key show default columns.
  columns: Record<string, string[]>
  // Window position and size at last close. null if not yet saved.
  window: SavedWindow | null
  // Cluster tabs open last time, in screen order.
  tabs: SavedTab[]
  // Position of the selected tab among tabs. 0 if tabs is empty.
  activeTab: number
  // Overall zoom, as an integer percent.
  zoom: number
  logView: SavedLogView
  savedSearches: SavedSearch[]
  // Kinds pinned at the top of the left pane. "group/plural" ("apps/deployments"; core is "/pods").
  // Not the kind ("/Pod").
  pinnedKinds: string[]
  // Headings collapsed in the left pane.
  collapsedCategories: string[]
  // Recent connections. Newest first, up to RECENT_TARGETS_LIMIT. Pasted ones are not included.
  recentTargets: ConnectionTarget[]
  // Folder searched for kubeconfig. seal plays the same role as the mark on file sources; it is not
  // read until verified.
  kubeconfigFolder: { path: string; seal: string | null } | null
  // Per-cluster values.
  clusters: SavedCluster[]
  // Images used by Debug. The first is the default. If empty, the UI default.
  debugImages: string[]
  links: SavedLink[]
  // Terminal app ID. null is the OS default.
  terminalApp: string | null
  // Whether to check for a new version at startup.
  checkForUpdates: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  rowDensity: DEFAULT_ROW_DENSITY,
  hideConsoleWindows: false,
  columns: {},
  window: null,
  tabs: [],
  activeTab: 0,
  zoom: 100,
  logView: {
    timestamps: "off",
    wrap: false,
    separators: false,
    podNames: true,
  },
  savedSearches: [],
  pinnedKinds: [],
  collapsedCategories: [],
  recentTargets: [],
  kubeconfigFolder: null,
  clusters: [],
  debugImages: [],
  links: [],
  terminalApp: null,
  checkForUpdates: false,
}

export const savedSearchId = (search: SavedSearch) => search.name

// Keeps only matching items. If nothing is removed, returns the given array as is.
const keep = <T>(items: T[], kept: (item: T) => boolean): T[] =>
  items.every(kept) ? items : items.filter(kept)

// Tidies before saving. Of duplicates the first is kept, and over the count limit older (later)
// ones are dropped. Recent connections of pasted kubeconfigs and clusters whose values are all
// empty are removed too. The reader (adapter/out/settings-file.ts) rejects duplicates, so writing
// without tidying would make the whole file unreadable at next launch. Fields with nothing to
// remove use the given values as is (so each save does not break UI memos).
export function tidySettings(settings: Settings): Settings {
  const recent = keep(
    settings.recentTargets,
    (target) => target.source.kind !== "text",
  )
  const tidied = settings.clusters.map(tidyCluster)
  const clusters = keep(
    tidied.every((cluster, at) => cluster === settings.clusters[at])
      ? settings.clusters
      : tidied,
    (cluster) => !isEmptyCluster(cluster),
  )
  return {
    ...settings,
    savedSearches: uniqueBy(settings.savedSearches, savedSearchId),
    pinnedKinds: uniqueBy(settings.pinnedKinds, String),
    collapsedCategories: uniqueBy(settings.collapsedCategories, String),
    recentTargets: firstOf(uniqueBy(recent, targetId), RECENT_TARGETS_LIMIT),
    clusters: uniqueBy(clusters, clusterId),
    debugImages: uniqueBy(settings.debugImages, String),
  }
}
