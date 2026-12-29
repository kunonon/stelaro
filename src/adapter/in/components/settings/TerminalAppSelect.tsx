import { useId } from "react"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import type { TerminalApp } from "@/domain/terminal-app"

// The terminal app opened by Open in Terminal
export function TerminalAppSelect({
  apps,
  error,
  chosen,
  onChange,
}: {
  // null if not read yet
  apps: readonly TerminalApp[] | null
  // Why the list could not be read. Empty if none.
  error: string
  // The saved ID. null means the first one found.
  chosen: string | null
  onChange: (id: string | null) => void
}) {
  const id = useId()
  const hintId = useId()
  const first = apps?.find(({ installed }) => installed)
  // An ID chosen on another computer is also shown as selected
  const unknown =
    chosen !== null && apps !== null && !apps.some((app) => app.id === chosen)
  return (
    <div className="flex items-center justify-between gap-6 rounded-lg border px-4 py-3">
      <div>
        <label htmlFor={id} className="text-sm font-medium">
          Terminal app
        </label>
        <div id={hintId} className="text-xs text-muted-foreground">
          <p>
            Opened by Open in Terminal, in the menu of the cluster name and of
            each tab
          </p>
          {error && (
            <p className="text-destructive">
              {`Could not find the terminal apps: ${error}`}
            </p>
          )}
        </div>
      </div>
      <NativeSelect
        id={id}
        // Wrap the description side so that the chosen app's name is not cut off
        className="shrink-0"
        aria-describedby={hintId}
        value={chosen ?? ""}
        disabled={apps === null}
        onChange={(event) => onChange(event.currentTarget.value || null)}
      >
        <NativeSelectOption value="">
          {`Automatic${apps === null ? "" : ` (${first?.name ?? "none found"})`}`}
        </NativeSelectOption>
        {unknown && (
          <NativeSelectOption value={chosen}>
            {`${chosen} (not available here)`}
          </NativeSelectOption>
        )}
        {apps?.map((app) => (
          <NativeSelectOption
            key={app.id}
            value={app.id}
            disabled={!app.installed && app.id !== chosen}
          >
            {app.installed ? app.name : `${app.name} (not installed)`}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  )
}
