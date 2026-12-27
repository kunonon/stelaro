import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import {
  DEBUG_CONTAINERS_COLUMN,
  debugContainersOf,
  debugContainersText,
} from "@/domain/debug-containers"
import type { ResourceRow } from "@/domain/resource"

// The column of remaining Debug containers added to the Pod list. Hidden by default (it would be an
// empty column in clusters that do not use Debug).
export function debugContainersColumn(): ExtraColumn {
  const written = (row: ResourceRow) =>
    debugContainersText(debugContainersOf(row.object))
  return {
    name: DEBUG_CONTAINERS_COLUMN,
    kept: true,
    hidden: true,
    cell: written,
    text: written,
    // Sorted by Pods with running ones, then by the number remaining
    sortValue: (row) => {
      const containers = debugContainersOf(row.object)
      const running = containers.filter(({ state }) => state === "running")
      return containers.length === 0
        ? null
        : running.length * 1000 + containers.length
    },
  }
}
