import type { ReactNode } from "react"
import type { ClusterMapModel, MapSelection } from "@/domain/cluster-map"
import type { MapTarget } from "@/domain/map-locate"

// A result of examining the whole map (common causes and so on). Only one at a time is shown in the
// right panel.
export interface MapResult {
  // When it changes, the selected target is cleared and the new result is shown. Changed on every
  // re-examination.
  id: string
  // The name used for the panel heading and the back button (Back to …)
  title: string
  // The content. model is the current map. Calling select keeps the result and goes to the target's
  // explanation.
  // show moves the map until the target is visible and selects it. If hidden, filters are removed;
  // for things that cannot be selected (Services and so on), the row is highlighted.
  content: (
    select: (next: MapSelection) => void,
    model: ClusterMapModel,
    show: (target: MapTarget) => void,
  ) => ReactNode
}

// A mark added as text to a map workload row. title is the explanation shown on hover.
export interface MapRowMark {
  id: string
  text: string
  title: string
}

// The key is WorkloadNode.key
export type MapRowMarks = ReadonlyMap<string, readonly MapRowMark[]>
