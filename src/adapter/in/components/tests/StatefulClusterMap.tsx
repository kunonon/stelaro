import { type ComponentProps, useState } from "react"
import { ClusterMap } from "@/adapter/in/components/ClusterMap"
import { NO_MAP_FILTER } from "@/domain/map-filter"

type Props = ComponentProps<typeof ClusterMap>
type Held =
  | "scope"
  | "onScopeChange"
  | "namespaces"
  | "contextNamespace"
  | "onScopeOpen"
  | "filter"
  | "onFilterChange"
  | "panelWidth"
  | "onPanelWidthChange"
  | "refused"

// Like App's MapPane, a map that holds the scope, filter, and panel width. Passed props take
// priority.
export function StatefulClusterMap(
  props: Omit<Props, Held> & Partial<Pick<Props, Held>>,
) {
  const [scope, setScope] = useState<string | null>(null)
  const [filter, setFilter] = useState(NO_MAP_FILTER)
  const [width, setWidth] = useState<number | null>(null)
  return (
    <ClusterMap
      scope={scope}
      onScopeChange={setScope}
      namespaces={[]}
      contextNamespace={null}
      onScopeOpen={() => {}}
      filter={filter}
      onFilterChange={setFilter}
      panelWidth={width}
      onPanelWidthChange={setWidth}
      refused={[]}
      {...props}
    />
  )
}
