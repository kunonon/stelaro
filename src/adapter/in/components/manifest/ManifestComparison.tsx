import { lazy, type ReactNode, Suspense, useEffect, useId, useRef } from "react"
import { ConnectedTabSelect } from "@/adapter/in/components/ConnectedTabSelect"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { Loading } from "@/adapter/in/components/Loading"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import type { ComparisonView } from "@/adapter/in/hooks/useManifestComparison"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { Input } from "@/adapter/in/ui/input"
import type { SecretKey, SecretKeyState } from "@/domain/compare-manifests"
import type { ColorScheme } from "@/domain/settings"

// Not loaded until opened (same as ManifestReview)
const DiffViewer = lazy(() => import("@/adapter/in/ui/diff-viewer"))

const KEY_STATES: Record<SecretKeyState, string> = {
  same: "Same",
  different: "Different",
  "missing-here": "Missing in this Secret",
  "missing-there": "Missing in the other Secret",
}

function Field({
  id,
  label,
  children,
}: {
  id: string
  label: string
  children: ReactNode
}) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <label htmlFor={id} className="text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  )
}

function NameInput({
  id,
  value,
  onChange,
}: {
  id: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <Input
      id={id}
      className="h-7 w-44"
      value={value}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  )
}

// A diff against a resource of the same kind in another tab or another namespace. Read-only;
// changes neither cluster.
export function ManifestComparison({
  comparison,
  colorScheme,
}: {
  comparison: ComparisonView
  colorScheme: ColorScheme
}) {
  const id = useId()
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), [])
  const { blocked, comparing, result, all } = comparison
  const same = result !== null && result.before === result.after
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-1.5">
        <h3
          ref={title}
          tabIndex={-1}
          className="mr-auto text-sm font-medium outline-none"
        >
          Compare with
        </h3>
        <Button variant="outline" size="sm" onClick={comparison.onClose}>
          Back to editing
        </Button>
      </div>
      <form
        className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-3 py-1.5 text-sm"
        onSubmit={(event) => {
          event.preventDefault()
          if (!comparing) comparison.onCompare()
        }}
      >
        <Field id={`${id}-tab`} label="Cluster tab">
          <ConnectedTabSelect
            id={`${id}-tab`}
            size="sm"
            tabs={comparison.tabs}
            value={comparison.tabId}
            onChange={comparison.onTab}
          />
        </Field>
        {comparison.namespace !== null && (
          <Field id={`${id}-namespace`} label="Namespace">
            <NameInput
              id={`${id}-namespace`}
              value={comparison.namespace}
              onChange={comparison.onNamespace}
            />
          </Field>
        )}
        <Field id={`${id}-name`} label="Name">
          <NameInput
            id={`${id}-name`}
            value={comparison.name}
            onChange={comparison.onName}
          />
        </Field>
        <DisabledHint reason={blocked}>
          <Button
            type="submit"
            size="sm"
            disabled={blocked !== null || comparing}
            focusableWhenDisabled
          >
            Compare
          </Button>
        </DisabledHint>
      </form>
      {/* Always draw the container so that completion of the comparison is announced */}
      <div role="status" className="text-sm">
        {comparing && (
          <p className="border-b px-3 py-1.5">
            <Loading label="Reading both resources…" />
          </p>
        )}
        {!result && !comparing && comparison.problem === "" && (
          <p className="px-3 py-1.5 text-muted-foreground">
            {blocked
              ? `${blocked}.`
              : "Press Compare to read both resources. Nothing is changed in either cluster."}
          </p>
        )}
        {same && (
          <p className="border-b px-3 py-1.5">
            {result.keys?.some(({ state }) => state === "different")
              ? "Only the values of some keys differ."
              : all
                ? "No differences."
                : "No differences in the fields that are compared."}
          </p>
        )}
      </div>
      {comparison.problem && (
        <p
          role="alert"
          className="border-b px-3 py-1.5 text-sm wrap-anywhere text-destructive"
        >
          {comparison.problem}
        </p>
      )}
      {comparison.stale && (
        <p className="border-b px-3 py-1.5 text-sm wrap-anywhere text-warning">
          {comparison.stale}
        </p>
      )}
      {comparison.unsaved && (
        <p className="border-b px-3 py-1.5 text-sm">
          Unsaved changes are not compared.
        </p>
      )}
      {result && (
        <>
          <div className="flex items-start gap-3 border-b px-3 py-1.5 text-sm">
            <label
              htmlFor={`${id}-all`}
              className="flex shrink-0 items-center gap-1.5"
            >
              <Checkbox
                id={`${id}-all`}
                checked={all}
                onChange={(event) =>
                  comparison.onAll(event.currentTarget.checked)
                }
              />
              Show all fields
            </label>
            {result.removed.length > 0 && (
              <p
                // Keeps the diff area even with many items
                // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region
                tabIndex={0}
                className="max-h-16 min-w-0 overflow-y-auto rounded-sm wrap-anywhere text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Not compared:{" "}
                <span className="font-mono text-xs">
                  {result.removed.join(", ")}
                </span>
              </p>
            )}
          </div>
          {result.keys && (
            <div className="max-h-1/2 shrink-0 space-y-1 overflow-y-auto border-b px-3 py-2 text-sm">
              <p className="text-muted-foreground">
                The values of a Secret are never shown here.
              </p>
              {result.keys.length === 0 ? (
                <p>Neither Secret has any keys.</p>
              ) : (
                <SectionTable
                  label="Secret keys"
                  columns={[
                    {
                      name: "Key",
                      cell: ({ name }: SecretKey) => (
                        <span className="font-mono text-xs">{name}</span>
                      ),
                      sortValue: ({ name }) => name,
                      wrap: "wide",
                    },
                    {
                      name: "Value",
                      cell: ({ state }: SecretKey) => KEY_STATES[state],
                      sortValue: ({ state }) => KEY_STATES[state],
                    },
                  ]}
                  rows={result.keys}
                  rowKey={({ name }) => name}
                />
              )}
            </div>
          )}
          {!same && (
            <>
              <p className="flex flex-wrap gap-x-4 border-b px-3 py-1 font-mono text-xs">
                <span>- {result.names.own}</span>
                <span>+ {result.names.other}</span>
              </p>
              <Suspense
                fallback={
                  <Loading
                    className="min-h-0 flex-1 p-3 text-sm"
                    label="Loading the diff…"
                  />
                }
              >
                <DiffViewer
                  className="min-h-0 flex-1"
                  original={result.before}
                  modified={result.after}
                  originalLabel={result.names.own}
                  modifiedLabel={result.names.other}
                  colorScheme={colorScheme}
                />
              </Suspense>
            </>
          )}
        </>
      )}
    </div>
  )
}
