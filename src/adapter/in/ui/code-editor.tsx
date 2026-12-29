import { useEffect, useImperativeHandle, useRef } from "react"
import {
  attachAssist,
  type EditorAssist,
  toMonacoRange,
} from "@/adapter/in/ui/editor-assist"
import { monaco } from "@/adapter/in/ui/monaco"
import { isImeKey } from "@/adapter/in/ui/shortcut"
import type { TextRange } from "@/domain/yaml-cursor"

// One squiggle in the editor.
export interface CodeEditorMarker extends TextRange {
  message: string
  severity: "error" | "warning" | "info"
}

// Operations the parent calls.
export interface CodeEditorHandle {
  // Moves the cursor to that row and column (1-based), reveals it, and moves focus.
  goTo: (line: number, column: number) => void
  focus: () => void
  // The cursor position (1-based). Row 1, column 1 at the start of the body.
  position: () => { line: number; column: number }
  // Replaces the range and moves the cursor after it (without scrolling into view). Reported with
  // onChange like a user edit, and can be undone.
  replace: (range: TextRange, text: string) => void
}

interface CodeEditorProps {
  ref?: React.Ref<CodeEditorHandle>
  value: string
  onChange?: (value: string) => void
  markers?: readonly CodeEditorMarker[]
  // Field hovers (hover the pointer or ⌘K ⌘I, Ctrl+K Ctrl+I) and completions (Ctrl+Space).
  assist?: EditorAssist
  readOnly?: boolean
  colorScheme?: "dark" | "light"
  className?: string
  "aria-label"?: string
}

const SEVERITY = {
  error: monaco.MarkerSeverity.Error,
  warning: monaco.MarkerSeverity.Warning,
  info: monaco.MarkerSeverity.Info,
}

// Whether a hover is shown. It is not in Monaco's public types, so check the name in
// contentHoverController.js when upgrading.
const HOVER_ID = "editor.contrib.contentHover"
type HoverContribution = monaco.editor.IEditorContribution & {
  isHoverVisible?: boolean
}

// A component that edits YAML in the same editor as VS Code (Monaco). The language is fixed to
// YAML.
// colorScheme rewrites one theme for all of Monaco, so different colorScheme values cannot be
// passed to multiple editors.
// onChange reports only the user's edits. It is not called for updates caused by the parent
// changing value.
// Issues passed to markers are shown as squiggles over the matching range. The issue text is read
// by hovering the squiggle.
function CodeEditor({
  ref,
  value,
  onChange,
  markers,
  assist,
  readOnly = false,
  colorScheme = "dark",
  className,
  "aria-label": ariaLabel,
}: CodeEditorProps) {
  const container = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  // The editor is created only once, on the first render. onChange, which changes later, is called
  // through a ref.
  const changed = useRef(onChange)
  changed.current = onChange
  const assisting = useRef(assist)
  assisting.current = assist
  // Set only during the setValue that reflects the parent's value, to tell it apart from user
  // edits.
  const applyingValue = useRef(false)

  useImperativeHandle(ref, () => ({
    goTo: (line, column) => {
      const position = { lineNumber: line, column }
      // Right after a hidden editor is shown, its size has not been remeasured yet, so the visible
      // range cannot be determined.
      editor.current?.layout()
      editor.current?.setPosition(position)
      editor.current?.revealPositionInCenterIfOutsideViewport(position)
      editor.current?.focus()
    },
    focus: () => editor.current?.focus(),
    position: () => {
      const position = editor.current?.getPosition()
      return position
        ? { line: position.lineNumber, column: position.column }
        : { line: 1, column: 1 }
    },
    replace: (range, text) => {
      if (!editor.current) return
      editor.current.pushUndoStop()
      editor.current.executeEdits("stelaro", [
        { range: toMonacoRange(range), text },
      ])
      editor.current.pushUndoStop()
      const written = text.split("\n")
      const last = written[written.length - 1].length
      const end = {
        lineNumber: range.startLine + written.length - 1,
        column: written.length === 1 ? range.startColumn + last : last + 1,
      }
      editor.current.setPosition(end)
    },
  }))

  // biome-ignore lint/correctness/useExhaustiveDependencies: create the editor only once and apply prop changes in the effects below (value, readOnly, aria-label, colorScheme, markers)
  useEffect(() => {
    const host = container.current
    if (!host) return
    const created = monaco.editor.create(host, {
      value,
      language: "yaml",
      readOnly,
      // By default a non-editable editor shows no squiggles. Show issues while read-only too.
      renderValidationDecorations: "on",
      ariaLabel,
      automaticLayout: true,
      minimap: { enabled: false },
      // By default, words from the bodies of other open editors (including shown Secret values)
      // also appear in completions.
      wordBasedSuggestions: "off",
      scrollBeyondLastLine: false,
      tabSize: 2,
      fontSize: 13,
    })
    editor.current = created
    const model = created.getModel()
    if (model) attachAssist(model, () => assisting.current)
    const subscription = created.onDidChangeModelContent(() => {
      if (!applyingValue.current) changed.current?.(created.getValue())
    })
    // Escape that closes a hover is not passed to the pane surrounding the editor (it would close
    // the pane too).
    // Monaco stops Escape for completion and search, but not for the hover.
    const closeHover = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isImeKey(event)) return
      const hover = created.getContribution<HoverContribution>(HOVER_ID)
      if (!hover?.isHoverVisible) return
      event.preventDefault()
      event.stopPropagation()
      created.trigger("stelaro", "editor.action.hideHover", null)
    }
    host.addEventListener("keydown", closeHover, true)
    return () => {
      host.removeEventListener("keydown", closeHover, true)
      subscription.dispose()
      created.getModel()?.dispose()
      created.dispose()
      editor.current = null
    }
  }, [])

  useEffect(() => {
    // When it is just the change we reported coming back, do nothing so that the cursor does not
    // jump.
    if (editor.current && editor.current.getValue() !== value) {
      applyingValue.current = true
      // Even if a background re-read replaces the body, do not move the reading position.
      const view = editor.current.saveViewState()
      try {
        editor.current.setValue(value)
        editor.current.restoreViewState(view)
      } finally {
        applyingValue.current = false
      }
    }
  }, [value])

  useEffect(() => {
    editor.current?.updateOptions({ readOnly })
  }, [readOnly])

  useEffect(() => {
    editor.current?.updateOptions({ ariaLabel })
  }, [ariaLabel])

  useEffect(() => {
    monaco.editor.setTheme(colorScheme === "dark" ? "vs-dark" : "vs")
  }, [colorScheme])

  useEffect(() => {
    const model = editor.current?.getModel()
    if (!model) return
    monaco.editor.setModelMarkers(
      model,
      "stelaro",
      (markers ?? []).map((marker) => ({
        ...toMonacoRange(marker),
        message: marker.message,
        severity: SEVERITY[marker.severity],
      })),
    )
  }, [markers])

  return <div ref={container} className={className} />
}

export { CodeEditor }
