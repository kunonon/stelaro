import type { ReactNode } from "react"
import type { MapResult } from "@/adapter/in/components/map/map-result"
import { Button } from "@/adapter/in/ui/button"
import { ArrowLeftIcon, CloseIcon } from "@/adapter/in/ui/icons"
import { ResizeHandle } from "@/adapter/in/ui/resize-handle"
import type { ClusterMapModel, MapSelection } from "@/domain/cluster-map"
import type { MapTarget } from "@/domain/map-locate"

// Initial width (px). Narrow for a target only, wider while a result is shown.
const TARGET_WIDTH = 288
const RESULT_WIDTH = 384
const MIN_WIDTH = 240

// The frame of the map's right panel. It holds two kinds of content, "the selected target" and "a
// result for the whole map"; with neither, the legend is shown.
// Selecting a target while a result is shown keeps the result hidden (showing the same position on
// return) and puts a back button above the target.
export function MapSidePanel({
  target,
  result,
  model,
  legend,
  width,
  onWidthChange,
  onSelect,
  onShow,
  onBack,
  onResultClose,
}: {
  // The explanation of the selected target. null if nothing is selected.
  target: ReactNode | null
  result: MapResult | null
  // The current map. null if not yet read.
  model: ClusterMapModel | null
  legend: ReactNode
  // The width the user changed to. null if unchanged.
  width: number | null
  onWidthChange: (width: number) => void
  // Goes from a result row to the target
  onSelect: (next: MapSelection) => void
  // Moves from a result row to the target's place on the map
  onShow: (target: MapTarget) => void
  // Goes back from the target to the result
  onBack: () => void
  onResultClose: () => void
}) {
  const label = target ? "Selection" : result ? result.title : "Legend"
  return (
    <aside
      aria-label={label}
      className="relative flex shrink-0 flex-col border-l text-sm"
      style={{ width: width ?? (result ? RESULT_WIDTH : TARGET_WIDTH) }}
    >
      <ResizeHandle
        edge="left"
        aria-label="Resize the map panel"
        size={width}
        min={MIN_WIDTH}
        max={() => window.innerWidth / 2}
        onResize={onWidthChange}
      />
      {target && result && (
        <div className="shrink-0 border-b px-1.5 py-1">
          <Button
            variant="ghost"
            size="xs"
            className="max-w-full"
            onClick={onBack}
          >
            <ArrowLeftIcon />
            <span className="truncate">Back to {result.title}</span>
          </Button>
        </div>
      )}
      {target}
      {result && (
        <div
          key={result.id}
          hidden={target !== null}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <header className="flex items-start gap-2 border-b px-3 py-2">
            {/* Where focus moves after returning from a target. Not a Tab stop. */}
            <h3
              tabIndex={-1}
              className="-mx-1 rounded-sm px-1 min-w-0 flex-1 truncate font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring"
            >
              {result.title}
            </h3>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Close ${result.title}`}
              onClick={onResultClose}
            >
              <CloseIcon />
            </Button>
          </header>
          {model && result.content(onSelect, model, onShow)}
        </div>
      )}
      {!target && !result && legend}
    </aside>
  )
}
