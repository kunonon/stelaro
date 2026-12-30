import { createContext } from "react"
import type { ClusterColor, SavedCluster } from "@/domain/saved-cluster"

export type Mark = NonNullable<SavedCluster["mark"]>

// The mark on the tab's connection target. Passed through context so that it can also be shown next
// to save buttons deep down. null if unmarked.
export const ClusterMarkContext = createContext<Mark | null>(null)

export const MARK_COLOR_NAMES: Record<ClusterColor, string> = {
  teal: "Teal",
  blue: "Blue",
  violet: "Violet",
  pink: "Pink",
  slate: "Slate",
}

// Notice that a mark exists on a connection target with the same context name but a different API
// server, and none on the current one. Empty if none.
// It may be a different cluster, so it does not say the API server changed.
export function savedElsewhereText(others: SavedCluster[]): string {
  const names = [...new Set(others.flatMap(({ mark }) => mark?.name ?? []))]
  if (names.length === 0) return ""
  return names.length === 1
    ? `Mark ${names[0]} is saved for another API server`
    : `Marks ${names.join(", ")} are saved for other API servers`
}

// The background of the badge. The text is text-mark-foreground for every color.
export const MARK_FILLS: Record<ClusterColor, string> = {
  teal: "bg-mark-teal",
  blue: "bg-mark-blue",
  violet: "bg-mark-violet",
  pink: "bg-mark-pink",
  slate: "bg-mark-slate",
}

// The background of the connection row while Writable. On the band, the ratio between the
// background of open buttons and --ring is insufficient, so the focus border uses the text color.
// The ratios of the text and buttons on top are checked in ui/tests/theme-contrast.test.ts.
const RING = "[--ring:var(--foreground)]"
export const MARK_BANDS: Record<ClusterColor, string> = {
  teal: `bg-mark-teal/12 dark:bg-mark-teal/16 ${RING}`,
  blue: `bg-mark-blue/12 dark:bg-mark-blue/16 ${RING}`,
  violet: `bg-mark-violet/12 dark:bg-mark-violet/16 ${RING}`,
  pink: `bg-mark-pink/12 dark:bg-mark-pink/16 ${RING}`,
  slate: `bg-mark-slate/12 dark:bg-mark-slate/16 ${RING}`,
}
