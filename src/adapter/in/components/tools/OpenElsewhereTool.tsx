import { useId, useRef } from "react"
import { ConnectedTabSelect } from "@/adapter/in/components/ConnectedTabSelect"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import { Loading } from "@/adapter/in/components/Loading"
import type { OpenElsewhere } from "@/adapter/in/hooks/useOpenElsewhere"
import { Button } from "@/adapter/in/ui/button"

// Chooses the tab that opens the current place. what is the text of what to open.
export function OpenElsewhereTool({
  elsewhere,
  what,
}: {
  elsewhere: OpenElsewhere
  what: string[]
}) {
  const id = useId()
  const { tabs, tabId, blocked, checking } = elsewhere
  const open = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useFocusFallback(cancel, checking, open)
  const cluster = tabs.find((tab) => tab.id === tabId)?.name
  return (
    <form
      className="flex max-w-xl flex-col items-start gap-4 p-4 text-sm"
      onSubmit={(event) => {
        event.preventDefault()
        elsewhere.onOpen()
      }}
    >
      <div className="w-full space-y-1">
        <label htmlFor={id} className="font-medium">
          Cluster tab
        </label>
        <ConnectedTabSelect
          id={id}
          className="w-full"
          tabs={tabs}
          value={tabId}
          onChange={elsewhere.onTabChange}
        />
      </div>
      <ul className="w-full space-y-1 text-muted-foreground">
        {what.map((text) => (
          <li key={text} className="wrap-anywhere">
            {text}
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <DisabledHint reason={blocked}>
          <Button
            ref={open}
            type="submit"
            size="sm"
            disabled={blocked !== null || checking}
            focusableWhenDisabled
          >
            Open
          </Button>
        </DisabledHint>
        {checking && (
          <Button
            ref={cancel}
            variant="outline"
            size="sm"
            onClick={elsewhere.onCancel}
          >
            Cancel
          </Button>
        )}
        <span role="status">
          {checking && <Loading label={`Checking ${cluster ?? "the tab"}…`} />}
        </span>
      </div>
    </form>
  )
}
