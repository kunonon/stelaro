import { useRef, useState } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { clockTime } from "@/adapter/in/components/date-time"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import { Loading } from "@/adapter/in/components/Loading"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { DocumentsInput } from "@/adapter/in/components/tools/DocumentsInput"
import type {
  ComparedDocument,
  ManifestComparisonView,
  ReferenceCheck,
} from "@/adapter/in/hooks/useCompareManifests"
import type { ManifestFiles } from "@/adapter/in/hooks/useManifestFiles"
import { Button } from "@/adapter/in/ui/button"
import type { CodeEditorHandle } from "@/adapter/in/ui/code-editor"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import { plural } from "@/domain/plural"
import type { ResourceRef } from "@/domain/resource"
import type { ColorScheme } from "@/domain/settings"

const STATE_TEXT: Record<ComparedDocument["state"], string> = {
  same: "Same",
  different: "Different",
  missing: "Not in cluster",
  unread: "Cannot read",
}

const REFERENCE_TEXT: Record<ReferenceCheck["status"], string> = {
  found: "Found",
  missing: "Not found",
  unknown: "Can't check",
}

const STATES = ["different", "missing", "unread", "same"] as const

function Result({ state, reason, differences, references }: ComparedDocument) {
  const lost = references.filter(({ status }) => status === "missing").length
  return (
    <>
      <span className={state === "same" ? undefined : "text-warning"}>
        {STATE_TEXT[state]}
        {differences.length > 0 && `: ${plural(differences.length, "field")}`}
      </span>
      {reason && <p className="text-muted-foreground">{reason}</p>}
      {lost > 0 && (
        <p className="text-warning">
          {plural(lost, "referenced resource")} not found
        </p>
      )}
    </>
  )
}

function Details({ differences, onlyLive, references }: ComparedDocument) {
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-3">
      {differences.length > 0 && (
        // The ui/table header sticks to the top, so nesting would overlap the outer table's header
        // when scrolled
        <table aria-label="Different fields" className="w-full table-fixed">
          <thead className="text-left text-xs text-muted-foreground">
            <tr>
              {["Field", "In the file", "In the cluster"].map((name) => (
                <th key={name} className="pr-4 pb-1 font-medium">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="align-top">
            {differences.map(({ field, file, live }) => (
              <tr key={field}>
                <td className="pr-4 pb-1 font-mono text-xs">{field}</td>
                <td className="pr-4 pb-1">{file}</td>
                <td className="pb-1">{live}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {onlyLive.length > 0 && (
        <div>
          <Disclosure open={open} onOpenChange={setOpen}>
            {`${plural(onlyLive.length, "field")} only in the cluster`}
          </Disclosure>
          {open && (
            <>
              <p className="text-muted-foreground">
                These can be defaults, or fields that the file no longer has.
              </p>
              <ul className="font-mono text-xs">
                {onlyLive.map((field) => (
                  <li key={field}>{field}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {references.length > 0 && (
        <div>
          <h4 className="font-medium">References</h4>
          <ul>
            {references.map(({ key, label, status, note }) => (
              <li
                key={key}
                className={
                  status === "found" && note === "" ? undefined : "text-warning"
                }
              >
                {`${label}: ${REFERENCE_TEXT[status]}${note && `. ${note}`}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

// Matches local YAML against the real objects in the cluster. Does not change the cluster.
export function CompareManifestTool({
  text,
  onChange,
  files,
  comparison,
  colorScheme,
  onOpenYaml,
}: {
  text: string
  onChange: (text: string) => void
  files: ManifestFiles
  comparison: ManifestComparisonView
  colorScheme: ColorScheme
  onOpenYaml: (target: ResourceRef) => void
}) {
  const editor = useRef<CodeEditorHandle>(null)
  const { blocked, comparing, count, result } = comparison
  const start = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  // Cancel is removed when the comparison finishes
  useFocusFallback(cancel, comparing !== null, start)
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      <DocumentsInput
        editor={editor}
        text={text}
        problems={comparison.problems}
        files={files}
        colorScheme={colorScheme}
        summary={plural(count, "resource")}
        onChange={onChange}
      >
        {/* Do not shift Compare's position, because a repeated click would hit the Cancel that
            just appeared */}
        {comparing && (
          <Button
            ref={cancel}
            variant="outline"
            size="sm"
            onClick={comparison.cancel}
          >
            Cancel
          </Button>
        )}
        <DisabledHint reason={blocked}>
          <Button
            ref={start}
            size="sm"
            disabled={blocked !== null || comparing !== null}
            focusableWhenDisabled
            onClick={comparison.compare}
          >
            Compare
          </Button>
        </DisabledHint>
      </DocumentsInput>
      {/* Always draw the container so that completion and the count are announced */}
      <div role="status" className="shrink-0 px-3 text-sm">
        {comparing && (
          <p className="border-t py-2">
            <Loading
              // Reference checks can remain even after the documents are read
              label={
                comparing.total > 0 && comparing.done === comparing.total
                  ? "Checking references…"
                  : "Comparing…"
              }
              progress={comparing}
            />
          </p>
        )}
        {comparison.cancelled && (
          <p className="border-t py-2">Comparison cancelled.</p>
        )}
        {result && (
          <p className="border-t py-2">
            {[
              ...STATES.flatMap((state) => {
                const total = result.documents.filter(
                  (document) => document.state === state,
                ).length
                return total > 0
                  ? [`${total} ${STATE_TEXT[state].toLowerCase()}`]
                  : []
              }),
              ...(result.empty > 0
                ? [`${plural(result.empty, "empty document")} skipped`]
                : []),
            ].join(", ")}
            {`. Read at ${clockTime(result.readAt)}. Only fields written in the file are compared.`}
            {result.stale && (
              <span className="text-warning">
                {" The text changed after this comparison."}
              </span>
            )}
          </p>
        )}
      </div>
      {result && result.documents.length > 0 && (
        <section
          aria-label="Comparison"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region with no focusable element inside cannot be read through by keyboard alone (WKWebView)
          tabIndex={0}
          // The height does not change with content, so that opening a row does not move the
          // pressed row
          className="h-1/2 shrink-0 overflow-auto px-3 pb-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <SectionTable
            // Re-comparing closes the opened row
            key={result.readAt}
            label="Comparison"
            rows={result.documents}
            rowKey={({ key }) => key}
            detail={(row) =>
              row.differences.length +
                row.onlyLive.length +
                row.references.length >
              0 ? (
                <Details {...row} />
              ) : null
            }
            columns={[
              { name: "Resource", cell: ({ label }) => label, wrap: "wide" },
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
              { name: "Namespace", cell: ({ namespace }) => namespace },
              {
                name: "Result",
                cell: (row) => <Result {...row} />,
                wrap: "wide",
              },
              {
                name: "Actions",
                cell: ({ label, target }) =>
                  target && (
                    <Button
                      variant="outline"
                      size="xs"
                      aria-label={`Open the YAML of ${label}`}
                      onClick={() => onOpenYaml(target)}
                    >
                      Open YAML
                    </Button>
                  ),
              },
            ]}
          />
        </section>
      )}
    </div>
  )
}
