// When the mouse is over a map row, a card heading or a peer in the right panel (or it is focused
// by keyboard), only the arrows to it are emphasized and the rest dimmed. This decides which arrows
// to emphasize.
import type { EdgeDirection, MapEdge } from "@/domain/cluster-map"

// The hovered target. key is the workload key; null means a whole namespace card.
// direction is the direction when hovered from peers listed by direction, as in the right panel.
// null means both directions.
export interface MapTrace {
  namespace: string
  key: string | null
  direction: EdgeDirection | null
}

// Whether edge is an arrow to the hovered target. An arrow aggregated to a namespace card also
// matches when hovering a row of that namespace.
// namespaceOf looks up the namespace from a workload key.
export function traces(
  edge: MapEdge,
  trace: MapTrace,
  namespaceOf: (key: string) => string | undefined,
): boolean {
  if (trace.direction !== null && edge.direction !== trace.direction)
    return false
  if (edge.target.type === "namespace")
    return edge.target.name === trace.namespace
  return trace.key === null
    ? namespaceOf(edge.target.key) === trace.namespace
    : edge.target.key === trace.key
}
