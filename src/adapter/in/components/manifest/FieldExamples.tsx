import { useEffect, useRef } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { Loading } from "@/adapter/in/components/Loading"
import { READ_ONLY_REASON } from "@/adapter/in/components/read-only-text"
import type { ExamplesView } from "@/adapter/in/hooks/useFieldExamples"
import { Button } from "@/adapter/in/ui/button"
import {
  type FieldExamples as Examples,
  exampleText,
  type FieldExample,
} from "@/domain/field-examples"
import { plural } from "@/domain/plural"

const nameOf = ({ namespace, name }: FieldExample["names"][number]) =>
  namespace ? `${namespace}/${name}` : name

// Names of the resources using it. For those not passed, only the count is written.
function usedBy({ count, names }: FieldExample): string {
  const rest = count - names.length
  return [...names.map(nameOf), ...(rest > 0 ? [`and ${rest} more`] : [])].join(
    ", ",
  )
}

// The range read and the values not listed
function notesOf(
  { read, namespace, truncated, incomplete, more, withheld, long }: Examples,
  kind: string,
): string[] {
  return [
    `Read ${plural(read, `${kind} resource`)} in ${
      namespace === null
        ? "the cluster"
        : `${namespace} only, because listing the whole cluster is not allowed`
    }.`,
    ...(truncated ? ["There are more resources that were not read."] : []),
    ...(incomplete
      ? [`The rest of the list could not be read: ${incomplete}`]
      : []),
    ...(withheld > 0
      ? [`Not shown: ${plural(withheld, "value")} that may be secret.`]
      : []),
    ...(long > 0
      ? [`Not shown: ${plural(long, "value")} too long for one line.`]
      : []),
    ...(more > 0 ? [`Not shown: ${plural(more, "less common value")}.`] : []),
  ]
}

// Lists values for the field at the cursor, collected from resources of the same kind. Choosing one
// puts it in the body. Nothing is saved.
export function FieldExamples({
  view: { label, kind, examples, error, onClose },
  readOnly,
  onUse,
}: {
  view: ExamplesView
  readOnly: boolean
  onUse: (example: FieldExample) => void
}) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), [])
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-1.5">
        <h3
          ref={title}
          tabIndex={-1}
          className="mr-auto min-w-0 text-sm font-medium wrap-anywhere outline-none"
        >
          {label ? (
            <>
              Examples of <span className="font-mono text-xs">{label}</span>
            </>
          ) : (
            "Examples"
          )}
        </h3>
        <Button variant="outline" size="sm" onClick={onClose}>
          Back to editing
        </Button>
      </div>
      {/* Always draw the container so that completion of reading is announced */}
      <div role="status" className="text-sm">
        {!examples && !error && (
          <p className="px-3 py-1.5">
            <Loading label={`Reading other ${kind} resources…`} />
          </p>
        )}
        {examples && (
          <div className="border-b px-3 py-1.5">
            {notesOf(examples, kind).map((note) => (
              <p key={note} className="wrap-anywhere">
                {note}
              </p>
            ))}
            {examples.values.length === 0 && (
              <p>None of them has a value to show for this field.</p>
            )}
          </div>
        )}
      </div>
      {error && (
        <p
          role="alert"
          className="border-b px-3 py-1.5 text-sm wrap-anywhere text-destructive"
        >
          {error}
        </p>
      )}
      {examples && examples.values.length > 0 && (
        <ul
          aria-label="Examples"
          className="min-h-0 flex-1 divide-y overflow-auto"
        >
          {examples.values.map((example) => {
            const text = exampleText(example)
            return (
              <li key={text} className="flex items-center gap-3 px-3 py-1.5">
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-xs wrap-anywhere">{text}</p>
                  <p className="text-xs wrap-anywhere text-muted-foreground">
                    Used by {plural(example.count, "resource")}:{" "}
                    {usedBy(example)}
                  </p>
                </div>
                <DisabledHint reason={readOnly ? READ_ONLY_REASON : null}>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Use ${text}`}
                    disabled={readOnly}
                    focusableWhenDisabled
                    onClick={() => onUse(example)}
                  >
                    Use
                  </Button>
                </DisabledHint>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
