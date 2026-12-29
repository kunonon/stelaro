import { use } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { Loading } from "@/adapter/in/components/Loading"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import { TemplateDiff } from "@/adapter/in/components/revisions/TemplateDiff"
import type {
  RollbackPreview,
  RollbackReferences,
} from "@/adapter/in/hooks/useRollbackWork"
import { Button } from "@/adapter/in/ui/button"
import { LockIcon } from "@/adapter/in/ui/icons"
import { plural } from "@/domain/plural"
import type { ColorScheme } from "@/domain/settings"

function References({ lines, error, scope }: RollbackPreview["references"]) {
  return (
    <section aria-label="References" className="flex flex-col gap-1.5">
      <h4 className="font-medium">References</h4>
      {error ? (
        <p role="alert" className="break-words text-destructive">
          Could not check references: {error}
        </p>
      ) : lines === null ? (
        <Loading label="Checking references…" />
      ) : lines.length === 0 ? (
        <p className="text-muted-foreground">
          This template names no references.
        </p>
      ) : (
        <SectionTable
          label="References"
          columns={[
            {
              name: "Resource",
              wrap: "narrow",
              cell: ({ key, keys }: RollbackReferences[number]) => (
                <div className="min-w-40">
                  {key}
                  {keys && (
                    <div className="text-muted-foreground">Keys: {keys}</div>
                  )}
                </div>
              ),
            },
            {
              name: "Used in",
              wrap: "narrow",
              cell: ({ where }) => (
                <div className="min-w-32">
                  {where.map((line) => (
                    <div key={line}>{line}</div>
                  ))}
                </div>
              ),
            },
            {
              name: "Status",
              wrap: "wide",
              cell: ({ status }) => (
                <span
                  className={
                    status.problem ? "font-medium text-destructive" : undefined
                  }
                >
                  {status.text}
                </span>
              ),
            },
          ]}
          rows={lines}
          rowKey={({ key }) => key}
        />
      )}
      <p className="text-muted-foreground">{scope}</p>
    </section>
  )
}

// The confirmation before rolling back to a previous revision. Shows what happens, whether
// references exist and the template diff before sending.
export function RollbackWork({
  label,
  question,
  content,
  error,
  references,
  confirm,
  blocked,
  readOnly,
  busy,
  colorScheme,
  onReadAgain,
  onCancel,
  onConfirm,
}: RollbackPreview & { busy: string | null; colorScheme: ColorScheme }) {
  const lockReason = use(LockReasonContext)
  const reason = blocked ?? busy
  const stopped = readOnly || reason !== null
  return (
    <div className="flex min-h-full flex-col gap-4">
      <p className="font-medium wrap-anywhere">{question}</p>
      {error && (
        <p role="alert" className="break-words text-destructive">
          {error}
        </p>
      )}
      {content && content.notes.length > 0 && (
        <ul aria-label="What happens" className="flex flex-col gap-1">
          {content.notes.map((note) => (
            <li key={note} className="wrap-anywhere">
              {note}
            </li>
          ))}
        </ul>
      )}
      {content && <References {...references} />}
      {content ? (
        <section
          aria-label="Pod template changes"
          className="flex min-h-0 flex-1 flex-col gap-1.5"
        >
          <h4 className="font-medium">
            {content.changes === 0
              ? "No changes in the pod template"
              : `${plural(content.changes, "field")} changed in the pod template`}
          </h4>
          {content.changes > 0 && (
            <TemplateDiff
              before={content.before}
              after={content.after}
              beforeLabel="Current template"
              afterLabel={`After rolling back to revision ${label}`}
              colorScheme={colorScheme}
            />
          )}
        </section>
      ) : (
        !error && (
          <Loading label="Reading the current template and the revision…" />
        )
      )}
      {/* Placed after references and diff, and kept at the bottom edge so it can be pressed even
          when long */}
      <div className="sticky -bottom-4 z-10 -mx-4 -mb-4 flex flex-wrap items-center gap-2 border-t bg-background px-4 py-2">
        <Button variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        {/* The lock mark is added only on tabs that cannot change */}
        <DisabledHint
          reason={readOnly ? lockReason : reason}
          icon={readOnly && <LockIcon className="size-3" />}
        >
          <Button
            size="sm"
            disabled={stopped}
            focusableWhenDisabled
            onClick={onConfirm}
          >
            {readOnly && <LockIcon />}
            {confirm}
          </Button>
        </DisabledHint>
        <Button variant="outline" size="sm" onClick={onReadAgain}>
          Read again
        </Button>
      </div>
    </div>
  )
}
