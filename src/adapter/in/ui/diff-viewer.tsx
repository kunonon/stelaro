import { useEffect, useRef } from "react"
import { monaco } from "@/adapter/in/ui/monaco"

interface DiffViewerProps {
  original: string
  modified: string
  // The accessible names of the left and right sides (or the rows stacked top and bottom when too
  // narrow).
  originalLabel: string
  modifiedLabel: string
  colorScheme?: "dark" | "light"
  className?: string
}

// The width for side by side. At or below this, one column.
const SIDE_BY_SIDE_PX = 900

// A component that shows the diff of two YAML documents read-only. Editing is not possible.
// If wide, they are side by side, otherwise stacked in one column (SIDE_BY_SIDE_PX).
// Exported as default so that React.lazy can load it.
export default function DiffViewer({
  original,
  modified,
  originalLabel,
  modifiedLabel,
  colorScheme = "dark",
  className,
}: DiffViewerProps) {
  const container = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!container.current) return
    const editor = monaco.editor.createDiffEditor(container.current, {
      readOnly: true,
      originalEditable: false,
      // By default, differences in leading and trailing whitespace are ignored, so indentation-only
      // changes do not appear in the diff.
      ignoreTrimWhitespace: false,
      hideUnchangedRegions: { enabled: true },
      // Shows additions and deletions with + and - as well as color.
      renderIndicators: true,
      renderMarginRevertIcon: false,
      renderGutterMenu: false,
      renderOverviewRuler: false,
      // Lets the user leave with Tab.
      tabFocusMode: true,
      originalAriaLabel: originalLabel,
      modifiedAriaLabel: modifiedLabel,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 13,
      // Leaving the width switch to Monaco fixes it to one column, even when wide, after it was
      // hidden with width 0 and returns.
      useInlineViewWhenSpaceIsLimited: false,
      renderSideBySide: container.current.clientWidth > SIDE_BY_SIDE_PX,
    })
    // The test environment (jsdom) has no ResizeObserver.
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(([entry]) => {
            const { width } = entry.contentRect
            // Do not change while hidden.
            if (width > 0)
              editor.updateOptions({
                renderSideBySide: width > SIDE_BY_SIDE_PX,
              })
          })
    observer?.observe(container.current)
    const model = {
      original: monaco.editor.createModel(original, "yaml"),
      modified: monaco.editor.createModel(modified, "yaml"),
    }
    editor.setModel(model)
    return () => {
      observer?.disconnect()
      editor.dispose()
      model.original.dispose()
      model.modified.dispose()
    }
  }, [original, modified, originalLabel, modifiedLabel])

  useEffect(() => {
    monaco.editor.setTheme(colorScheme === "dark" ? "vs-dark" : "vs")
  }, [colorScheme])

  return <div ref={container} className={className} />
}
