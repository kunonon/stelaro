import { useCopyNotice } from "@/adapter/in/components/copy-notice"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import type { ReadOnlyDraft } from "@/adapter/in/hooks/useReadOnlyDraft"
import { Button } from "@/adapter/in/ui/button"

// The line kept above the editor while the body is being written during readonly. Says that nothing
// is sent and offers copying.
export function DraftLine({ draft }: { draft: ReadOnlyDraft }) {
  const { notice, write } = useCopyNotice(draft.onCopy)
  const copies = [
    { label: "Copy YAML", reason: draft.yamlBlocked, text: draft.yaml },
    { label: "Copy as diff", reason: draft.diffBlocked, text: draft.diff },
  ]
  return (
    <div
      className={
        draft.on
          ? "flex flex-wrap items-center gap-2 border-b px-3 py-1.5"
          : undefined
      }
    >
      {/* The element is always present so that it is announced when writing starts */}
      <p role="status" className="text-sm">
        {draft.on && "Draft only. Nothing is sent to the cluster."}
      </p>
      {draft.on &&
        copies.map(({ label, reason, text }) => (
          <DisabledHint key={label} reason={reason}>
            <Button
              variant="outline"
              size="sm"
              disabled={reason !== null}
              focusableWhenDisabled
              onClick={() => write(text(), "Copied")}
            >
              {label}
            </Button>
          </DisabledHint>
        ))}
      <span
        role="status"
        className={`min-w-0 text-xs wrap-anywhere ${notice?.failed ? "text-destructive" : "text-muted-foreground"}`}
      >
        {notice?.text}
      </span>
    </div>
  )
}
