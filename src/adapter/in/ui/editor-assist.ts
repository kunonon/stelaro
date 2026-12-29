import { monaco } from "@/adapter/in/ui/monaco"
import type { Completion } from "@/domain/manifest-assist"
import type { TextRange } from "@/domain/yaml-cursor"

// Returns hovers and completions from a position in the body. The current body is passed without
// waiting for a re-render.
export interface EditorAssist {
  // lines are paragraphs. Shown as written (not read as Markdown or HTML).
  hover: (
    text: string,
    line: number,
    column: number,
  ) => { range: TextRange; lines: string[] } | null
  complete: (
    text: string,
    line: number,
    column: number,
  ) => { range: TextRange; items: Completion[] } | null
}

export const toMonacoRange = (range: TextRange): monaco.IRange => ({
  startLineNumber: range.startLine,
  startColumn: range.startColumn,
  endLineNumber: range.endLine,
  endColumn: range.endColumn,
})

// The description text is written by CRD authors, so escape all symbols so that it does not work as
// links, images or HTML.
export const plainMarkdown = (text: string) =>
  text.replace(/[!-/:-@[-`{-~]/g, "\\$&").replace(/\r?\n/g, "\n\n")

// Monaco registrations are one per language for the whole app, so dispatch by the editor's body.
const assists = new WeakMap<object, () => EditorAssist | undefined>()
let registered = false

function register() {
  if (registered) return
  registered = true
  monaco.languages.registerHoverProvider("yaml", {
    provideHover(model, { lineNumber, column }) {
      const found = assists
        .get(model)?.()
        ?.hover(model.getValue(), lineNumber, column)
      return (
        found && {
          range: toMonacoRange(found.range),
          contents: found.lines.map((line) => ({ value: plainMarkdown(line) })),
        }
      )
    },
  })
  monaco.languages.registerCompletionItemProvider("yaml", {
    provideCompletionItems(model, { lineNumber, column }) {
      const found = assists
        .get(model)?.()
        ?.complete(model.getValue(), lineNumber, column)
      if (!found) return { suggestions: [] }
      const range = toMonacoRange(found.range)
      return {
        // Rebuild on every keystroke. The filter text depends on the written value.
        incomplete: true,
        suggestions: found.items.map((item, index) => ({
          // The type is shown on unselected rows too.
          label: { label: item.label, description: item.detail },
          kind: monaco.languages.CompletionItemKind.Property,
          insertText: item.insert,
          filterText: item.filter,
          // Passed as a string, it is not read as Markdown.
          documentation: item.info,
          range,
          // Lists in the order passed.
          sortText: String(index).padStart(5, "0"),
        })),
      }
    },
  })
}

// Adds hovers and completions to the body. current returns the current assist each time it is
// called.
export function attachAssist(
  model: object,
  current: () => EditorAssist | undefined,
) {
  register()
  assists.set(model, current)
}
