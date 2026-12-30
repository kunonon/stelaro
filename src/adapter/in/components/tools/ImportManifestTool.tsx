import { useRef } from "react"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import { DocumentsInput } from "@/adapter/in/components/tools/DocumentsInput"
import type { ManifestFiles } from "@/adapter/in/hooks/useManifestFiles"
import type {
  ImportRow,
  ManifestImport,
} from "@/adapter/in/hooks/useManifestImport"
import { Button } from "@/adapter/in/ui/button"
import type { CodeEditorHandle } from "@/adapter/in/ui/code-editor"
import { LockIcon } from "@/adapter/in/ui/icons"
import { Spinner } from "@/adapter/in/ui/spinner"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { plural } from "@/domain/plural"
import type { ColorScheme } from "@/domain/settings"

const STATE_TEXT: Record<ImportRow["state"], string> = {
  unsent: "Not created",
  waiting: "Waiting for its CustomResourceDefinition…",
  sending: "Creating…",
  created: "Created",
  exists: "Already exists",
  failed: "Failed",
  unconfirmed: "Not confirmed",
}

const NOTE_CLASS: Record<ImportRow["notes"][number]["tone"], string> = {
  error: "text-destructive",
  warning: "text-warning",
  plain: "text-muted-foreground",
}

function Status({ state, notes }: ImportRow) {
  return (
    <>
      <span className="flex items-center gap-1.5">
        {state === "sending" || state === "waiting" ? (
          <Spinner className="size-3.5" />
        ) : state === "created" ? (
          <StatusDot tone="ok" />
        ) : state === "failed" || state === "unconfirmed" ? (
          <StatusDot tone="failing" />
        ) : null}
        {STATE_TEXT[state]}
      </span>
      {notes.map(({ tone, text }, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: warnings with the same text can repeat, and rows have no state
        <p key={at} className={NOTE_CLASS[tone]}>
          {text}
        </p>
      ))}
    </>
  )
}

// Creates one at a time from multi-document YAML. The body is above, the result per item below.
export function ImportManifestTool({
  text,
  onChange,
  files,
  importing,
  readOnly,
  colorScheme,
}: {
  text: string
  onChange: (text: string) => void
  files: ManifestFiles
  importing: ManifestImport
  readOnly: boolean
  colorScheme: ColorScheme
}) {
  const editor = useRef<CodeEditorHandle>(null)
  const createButton = useRef<HTMLButtonElement>(null)
  const { rows, pending, creating, blocked, lock } = importing
  const locked = readOnly || lock !== null
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      <DocumentsInput
        editor={editor}
        text={text}
        problems={importing.problems}
        files={files}
        readOnly={creating}
        colorScheme={colorScheme}
        summary={importing.summary}
        onChange={onChange}
      >
        <ReadOnlyHint readOnly={readOnly} reason={lock} blocked={blocked}>
          <Button
            ref={createButton}
            size="sm"
            disabled={locked || blocked !== null || creating}
            focusableWhenDisabled
            onClick={importing.create}
          >
            {locked && <LockIcon />}
            {creating
              ? "Creating…"
              : pending === 0
                ? "Create resources"
                : `Create ${plural(pending, "resource")}`}
          </Button>
        </ReadOnlyHint>
      </DocumentsInput>
      {rows.length > 0 && (
        <section
          aria-label="Resources in these manifests"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region with no focusable element inside cannot be read through by keyboard alone (WKWebView)
          tabIndex={0}
          // The height does not change with content, so that opening a row or growing text does not
          // move the pressed row
          className="h-1/2 shrink-0 overflow-auto border-t px-3 py-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <SectionTable
            label="Resources in these manifests"
            rows={rows}
            rowKey={({ key }) => key}
            columns={[
              {
                name: "Resource",
                cell: ({ label }) => label,
                wrap: "wide",
              },
              {
                name: "Line",
                cell: ({ line }) => (
                  <Button
                    variant="link"
                    size="text"
                    aria-label={`Go to line ${line}`}
                    onClick={() => editor.current?.goTo(line, 1)}
                  >
                    {line}
                  </Button>
                ),
              },
              {
                name: "Namespace",
                cell: ({ namespace }) =>
                  namespace === ""
                    ? "Not namespaced"
                    : (namespace ?? "Unknown"),
              },
              {
                name: "Status",
                cell: (row) => <Status {...row} />,
                wrap: "wide",
              },
              {
                name: "Actions",
                cell: ({ label, onOpen, onRetry }) => (
                  <span className="flex gap-1.5">
                    {onOpen && (
                      <Button
                        variant="outline"
                        size="xs"
                        aria-label={`Open ${label}`}
                        disabled={creating}
                        focusableWhenDisabled
                        onClick={onOpen}
                      >
                        Open
                      </Button>
                    )}
                    {onRetry && (
                      <Button
                        variant="outline"
                        size="xs"
                        aria-label={`Try ${label} again`}
                        // This button disappears when pressed, so move focus to Create, pressed
                        // next
                        onClick={() => {
                          onRetry()
                          createButton.current?.focus()
                        }}
                      >
                        Try again
                      </Button>
                    )}
                  </span>
                ),
              },
            ]}
          />
        </section>
      )}
    </div>
  )
}
