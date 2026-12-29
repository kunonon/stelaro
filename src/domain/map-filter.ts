import type { MapSelection } from "@/domain/cluster-map"

// The map filter state. To add a field, add it here and to NO_MAP_FILTER, and add ones chosen from
// the Filter menu to MENU_FILTERS too.
export interface MapFilter {
  // Text the name contains.
  text: string
  // Only those failing or getting ready.
  problemsOnly: boolean
  // Filtered by a row of the shared cause (What they share). A Node name, an Application key, a
  // cause sentence.
  node?: string
  application?: string
  cause?: string
  // problemsOnly before filtering by a shared cause row. Filtering by a row also turns on Problems
  // only, so it is restored when removed.
  problemsBefore?: boolean
  // Selected, keeping only related parties (map-related.ts). name is kept to show it even after it
  // disappears.
  related?: { selection: MapSelection; name: string }
  // Keeps only workloads concentrated in one zone (zones.ts).
  oneZone?: boolean
  // The Node whose outage impact is being viewed. Rows are not hidden; Pods not on that Node are
  // dimmed.
  impactNode?: string
}

export const NO_MAP_FILTER: MapFilter = { text: "", problemsOnly: false }

export interface ActiveMapFilter {
  id: keyof MapFilter
  // A sentence for an active condition, such as "Node: node-3".
  label: string
}

// Filters chosen from the Filter menu, and their sentences when active (null when not). Text and
// Problems only have dedicated controls that show their state, so they are not included.
const MENU_FILTERS: {
  id: keyof MapFilter
  label: (filter: MapFilter) => string | null
}[] = [
  { id: "node", label: ({ node }) => (node ? `Node: ${node}` : null) },
  {
    id: "application",
    // key is Application/<namespace>/<name>
    label: ({ application }) =>
      application ? `Application: ${application.split("/").pop()}` : null,
  },
  { id: "cause", label: ({ cause }) => (cause ? `Cause: ${cause}` : null) },
  {
    id: "related",
    label: ({ related }) => (related ? `Related to: ${related.name}` : null),
  },
  {
    id: "oneZone",
    label: ({ oneZone }) => (oneZone ? "Only in one zone" : null),
  },
  {
    id: "impactNode",
    label: ({ impactNode }) =>
      impactNode ? `Node impact: ${impactNode}` : null,
  },
]

// Filters listed under the heading with a button to remove them.
export function menuFilters(
  filter: MapFilter,
  known = MENU_FILTERS,
): ActiveMapFilter[] {
  return known.flatMap(({ id, label }) => {
    const text = label(filter)
    return text === null ? [] : [{ id, label: text }]
  })
}

export function withoutFilter(
  filter: MapFilter,
  id: keyof MapFilter,
): MapFilter {
  const next = { ...filter, [id]: NO_MAP_FILTER[id] }
  return menuFilters(next).length === 0 ? withoutMenuFilters(next) : next
}

// Filters by a shared cause row. The count is taken from not-ready Pods across the whole map, so
// the name filter is removed and Problems only is turned on.
export const narrowedBy = (
  { problemsOnly, problemsBefore = problemsOnly }: MapFilter,
  by: "node" | "application" | "cause",
  value: string,
): MapFilter => ({
  ...NO_MAP_FILTER,
  problemsOnly: true,
  problemsBefore,
  [by]: value,
})

// Removes all filters chosen from the menu. Keeps the text and the Problems only the user chose.
// Also used when the scope changes (what was filtered by Node or Application may not exist in
// another scope).
export const withoutMenuFilters = ({
  text,
  problemsOnly,
  problemsBefore = problemsOnly,
}: MapFilter): MapFilter => ({
  ...NO_MAP_FILTER,
  text,
  problemsOnly: problemsBefore,
})

// Whether a filter that can hide rows is active (impactNode only dims).
export const hidesRows = (filter: MapFilter): boolean =>
  filter.text.trim() !== "" ||
  filter.problemsOnly ||
  menuFilters(filter).some(({ id }) => id !== "impactNode")

// Removes all filters that hide rows.
export const withoutHiding = ({ impactNode }: MapFilter): MapFilter =>
  impactNode ? { ...NO_MAP_FILTER, impactNode } : NO_MAP_FILTER
