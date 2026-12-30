import { Loading } from "@/adapter/in/components/Loading"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import type { BulkChangeTool as Tool } from "@/adapter/in/hooks/useBulkChange"
import { Button } from "@/adapter/in/ui/button"
import { LockIcon } from "@/adapter/in/ui/icons"
import type { BulkAction } from "@/domain/bulk-change"

// The question for changing the selected resources together. Shows the destination, counts per
// namespace, all names and the impact before starting.
export function BulkChangeTool({
  tool,
  action,
  onStart,
  onCancel,
}: {
  tool: Tool
  action: BulkAction
  onStart: () => void
  onCancel: () => void
}) {
  const { groups, notes, confirm, readOnly, blocked } = tool
  // With mixed kinds, write the kind before the name
  const mixed =
    new Set(
      groups.flatMap(({ items }) => items.map(({ item }) => item.kind.kind)),
    ).size > 1
  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        <p className="font-medium wrap-anywhere">{tool.question}</p>
        {tool.checking && <Loading label="Checking what this affects…" />}
        <ul aria-label="What happens" className="flex flex-col gap-1">
          {notes.map((note) => (
            <li key={note} className="wrap-anywhere">
              {note}
            </li>
          ))}
        </ul>
        {groups.map(({ namespace, items }) => (
          <section
            key={namespace ?? ""}
            aria-label={namespace ?? "Not in a namespace"}
          >
            <h3 className="font-medium wrap-anywhere">
              {namespace === null
                ? "Not in a namespace"
                : `Namespace ${namespace}`}
              <span className="ml-2 font-normal text-muted-foreground">
                {items.length}
              </span>
            </h3>
            <ul className="mt-1 pl-3">
              {items.map(({ item, problem }) => (
                <li key={item.uid} className="wrap-anywhere">
                  {mixed && `${item.kind.kind} `}
                  {item.name}
                  {problem && (
                    <span className="text-muted-foreground">
                      {` — will not be sent. ${problem}`}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t px-4 py-2">
        <Button variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <ReadOnlyHint readOnly={readOnly} blocked={blocked}>
          <Button
            variant={action === "delete" ? "destructive" : "default"}
            size="sm"
            disabled={readOnly || blocked !== null}
            focusableWhenDisabled
            onClick={onStart}
          >
            {readOnly && <LockIcon />}
            {confirm}
          </Button>
        </ReadOnlyHint>
      </div>
    </div>
  )
}
