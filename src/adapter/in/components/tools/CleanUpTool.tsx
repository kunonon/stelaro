import { useState } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import type { CleanUp } from "@/adapter/in/hooks/useCleanUp"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { LockIcon } from "@/adapter/in/ui/icons"
import type { FinishedGroup } from "@/domain/finished-pods"
import { plural } from "@/domain/plural"

// One row of Pods with the same reason and owner. Opening it lists the Pod names.
function Group({
  group: { reason, owner, namespace, held, items },
  manyNamespaces,
  checked,
  onToggle,
}: {
  group: FinishedGroup
  manyNamespaces: boolean
  checked: boolean
  onToggle: () => void
}) {
  const [open, setOpen] = useState(false)
  // Another namespace can have the same reason and an owner with the same name
  const name = `${reason}, ${owner ?? "no controller"}${manyNamespaces ? ` in ${namespace}` : ""}`
  return (
    <li className="border-b py-2">
      <div className="flex items-start gap-2">
        {/* biome-ignore lint/a11y/noLabelWithoutControl: the input is the input element Checkbox draws */}
        <label className="flex min-w-0 flex-1 items-start gap-2">
          <Checkbox className="mt-1" checked={checked} onChange={onToggle} />
          <span className="min-w-0 wrap-anywhere">
            {name}
            <span className="ml-2 text-muted-foreground">
              {plural(items.length, "pod")}
            </span>
            {held && (
              <span className="block text-muted-foreground">{held}</span>
            )}
          </span>
        </label>
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "Show"} pods: ${name}${held ? `. ${held}` : ""}`}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide pods" : "Show pods"}
        </Button>
      </div>
      {open && (
        <ul className="mt-1 max-h-48 overflow-y-auto pl-6">
          {items.map(({ uid, namespace, name }) => (
            <li key={uid} className="wrap-anywhere">
              {namespace}/{name}
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

// Cleans up finished Pods, selected by reason and owner
export function CleanUpTool({
  cleanUp,
  onStart,
  onCancel,
}: {
  cleanUp: CleanUp
  onStart: () => void
  onCancel: () => void
}) {
  const { groups, chosen, count, problems, notes, gaps, readOnly, blocked } =
    cleanUp
  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <p className="text-muted-foreground wrap-anywhere">{cleanUp.scope}</p>
        {cleanUp.error && (
          <p role="alert" className="break-words text-destructive">
            {cleanUp.error}
          </p>
        )}
        {cleanUp.loading && <Loading label="Reading the finished pods…" />}
        {groups?.length === 0 && (
          <p>
            {gaps.length > 0
              ? "No finished pods were found in what could be read."
              : "There are no finished pods."}
          </p>
        )}
        {gaps.length > 0 && (
          <ul aria-label="Could not be read" className="flex flex-col gap-1">
            {gaps.map((gap) => (
              <li key={gap} className="wrap-anywhere">
                {gap}
              </li>
            ))}
          </ul>
        )}
        {groups && groups.length > 0 && (
          <>
            <ul aria-label="Finished pods" className="border-t">
              {groups.map((group) => (
                <Group
                  key={group.key}
                  group={group}
                  manyNamespaces={cleanUp.manyNamespaces}
                  checked={chosen.has(group.key)}
                  onToggle={() => cleanUp.onToggle(group.key)}
                />
              ))}
            </ul>
            <p role="status" className="font-medium wrap-anywhere">
              {count > 0 ? cleanUp.question : blocked}
            </p>
            <ul aria-label="What happens" className="flex flex-col gap-1">
              {[...(count > 0 ? notes : []), ...problems].map((note) => (
                <li key={note} className="wrap-anywhere">
                  {note}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t px-4 py-2">
        <Button variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <ReadOnlyHint readOnly={readOnly} blocked={blocked}>
          <Button
            variant="destructive"
            size="sm"
            disabled={readOnly || blocked !== null}
            focusableWhenDisabled
            onClick={onStart}
          >
            {readOnly && <LockIcon />}
            {count > 0 ? `Delete ${plural(count, "pod")}` : "Delete pods"}
          </Button>
        </ReadOnlyHint>
        <Button variant="outline" size="sm" onClick={cleanUp.onReadAgain}>
          Read again
        </Button>
      </div>
    </div>
  )
}
