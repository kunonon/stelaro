import { useId } from "react"
import { ConnectedTabSelect } from "@/adapter/in/components/ConnectedTabSelect"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import type { CopyWork as Work } from "@/adapter/in/hooks/useCopyWork"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"

// The screen for choosing where to create a copy. Shows the destination and the fields removed
// before opening the add pane.
export function CopyWork({ work }: { work: Work }) {
  const id = useId()
  const { start, namespace, blocked } = work
  const cluster = work.tabs.find((tab) => tab.id === work.tabId)?.name
  return (
    <form
      className="max-w-xl space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        work.onOpen()
      }}
    >
      <div className="space-y-1">
        <label htmlFor={`${id}-tab`} className="font-medium">
          Cluster tab
        </label>
        <ConnectedTabSelect
          id={`${id}-tab`}
          className="w-full"
          tabs={work.tabs}
          value={work.tabId}
          onChange={work.onTabChange}
        />
      </div>
      {namespace !== null && (
        <div className="space-y-1">
          <label htmlFor={`${id}-namespace`} className="font-medium">
            Namespace
          </label>
          <Input
            id={`${id}-namespace`}
            value={namespace}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) =>
              work.onNamespaceChange(event.currentTarget.value)
            }
          />
        </div>
      )}
      <div className="space-y-2">
        {cluster && !blocked && (
          <p className="wrap-anywhere">
            This opens a manifest for {work.label}
            {namespace !== null && ` in ${namespace.trim()}`} on {cluster}.
            Nothing is created until you press Create.
          </p>
        )}
        {work.readOnly && (
          <p>
            That tab is read-only. You can read the manifest there, but you
            cannot edit it or create the copy until you make the tab writable.
          </p>
        )}
        {work.outOfScope && <p>{work.outOfScope}</p>}
        {start.notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        {start.removed.length > 0 && (
          <div>
            <h4 className="font-medium">Fields removed from the copy</h4>
            <ul className="font-mono text-xs">
              {start.removed.map((name) => (
                <li key={name} className="wrap-anywhere">
                  {name}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <DisabledHint reason={blocked}>
        <Button
          type="submit"
          size="sm"
          disabled={blocked !== null}
          focusableWhenDisabled
        >
          Open the manifest
        </Button>
      </DisabledHint>
    </form>
  )
}
