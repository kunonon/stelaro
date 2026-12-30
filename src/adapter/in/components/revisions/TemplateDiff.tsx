import { lazy, Suspense } from "react"
import type { ColorScheme } from "@/domain/settings"

// Not loaded until opened. This also keeps the diff component (Monaco) from loading in tests of
// other screens.
const DiffViewer = lazy(() => import("@/adapter/in/ui/diff-viewer"))

// The diff of two templates. Which revision is which is shown above with the same symbols as the
// diff line markers.
export function TemplateDiff({
  before,
  after,
  beforeLabel,
  afterLabel,
  colorScheme,
}: {
  before: string
  after: string
  beforeLabel: string
  afterLabel: string
  colorScheme: ColorScheme
}) {
  return (
    <div className="flex min-h-80 flex-1 flex-col border">
      <p className="flex flex-wrap gap-x-4 border-b px-3 py-1 font-mono text-xs">
        <span>- {beforeLabel}</span>
        <span>+ {afterLabel}</span>
      </p>
      {/* The diff component draws at 100% of its parent's height. It is overlaid on the area so
          that it does not collapse in a container without a set height (work screen). */}
      <div className="relative min-h-0 flex-1">
        <Suspense>
          <DiffViewer
            className="absolute inset-0"
            original={before}
            modified={after}
            originalLabel={beforeLabel}
            modifiedLabel={afterLabel}
            colorScheme={colorScheme}
          />
        </Suspense>
      </div>
    </div>
  )
}
