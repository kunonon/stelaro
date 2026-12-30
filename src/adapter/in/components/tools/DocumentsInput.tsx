import type { ReactNode, Ref } from "react"
import type { ManifestFiles } from "@/adapter/in/hooks/useManifestFiles"
import { Button } from "@/adapter/in/ui/button"
import { CodeEditor, type CodeEditorHandle } from "@/adapter/in/ui/code-editor"
import type { ManifestProblem } from "@/domain/manifest"
import type { ColorScheme } from "@/domain/settings"

// The field for pasting multiple documents separated by `---` or reading them from a file. Used by
// bulk create and comparison with the cluster.
export function DocumentsInput({
  editor,
  text,
  problems,
  files,
  readOnly = false,
  colorScheme,
  summary,
  children,
  onChange,
}: {
  editor: Ref<CodeEditorHandle>
  text: string
  problems: readonly ManifestProblem[]
  files: ManifestFiles
  // The body cannot be changed while sending
  readOnly?: boolean
  colorScheme: ColorScheme
  // Number of documents read. Changes are announced.
  summary: string
  // This tool's operation, placed at the right end
  children: ReactNode
  onChange: (text: string) => void
}) {
  return (
    <div className="flex min-h-40 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-end gap-2 border-b px-3 py-1.5">
        <span
          role="status"
          className="mr-auto min-w-0 text-sm text-muted-foreground"
        >
          {text.trim() === ""
            ? "Paste one or more manifests, separated by ---"
            : summary}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={readOnly || files.reading}
          focusableWhenDisabled
          onClick={files.choose}
        >
          Choose files…
        </Button>
        {children}
      </div>
      {files.errors.map((error) => (
        <p
          key={error}
          role="alert"
          className="border-b px-3 py-1.5 text-sm wrap-anywhere text-destructive"
        >
          {error}
        </p>
      ))}
      <CodeEditor
        ref={editor}
        aria-label="Manifests"
        className="min-h-24 flex-1"
        value={text}
        onChange={onChange}
        markers={problems}
        readOnly={readOnly}
        colorScheme={colorScheme}
      />
      <p className="shrink-0 border-t px-3 py-1 text-xs text-muted-foreground">
        Press Ctrl+M (Ctrl+Shift+M on macOS) to switch Tab between indenting and
        moving focus.
      </p>
    </div>
  )
}
