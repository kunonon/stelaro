import { baselineEntries } from "@/adapter/in/components/change-notes"
import { dayTime } from "@/adapter/in/components/date-time"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"

// The entries of the map's Filter menu. zonesBlocked is why it is known that filtering by zone is
// impossible.
export const focusFilterEntries = (
  zonesBlocked: string | null,
  { node, oneZone }: { node: () => void; oneZone: () => void },
): MenuEntry[] => [
  { id: "node-impact", label: "Node impact…", select: node },
  {
    id: "one-zone",
    label: "Only in one zone",
    disabled: zonesBlocked,
    select: oneZone,
  },
]

// The entry in the map's "⋯" that checks once when pressed
export const checkRestartEntry = (select: () => void): MenuEntry => ({
  id: "check-restartability",
  label: "Check restartability",
  group: "check",
  select,
})

// The baseline entries of the map's "⋯". Set baseline and Clear baseline are the same as in the
// list.
export function mapBaselineEntries(
  baseline: { at: number } | null,
  blocked: string | null,
  {
    set,
    show,
    clear,
  }: { set: () => void; show: () => void; clear: () => void },
): MenuEntry[] {
  const [first, ...rest] = baselineEntries(baseline, blocked, { set, clear })
  return [
    first,
    ...(baseline
      ? [
          {
            id: "show-changes",
            label: `Show changes since ${dayTime(baseline.at, Date.now())}`,
            group: "baseline",
            disabled: blocked,
            select: show,
          },
        ]
      : []),
    ...rest,
  ]
}
