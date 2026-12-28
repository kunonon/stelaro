import { type KeyboardEvent, type Ref, useState } from "react"
import { Button } from "@/adapter/in/ui/button"
import { ChevronDownIcon, NamespaceIcon } from "@/adapter/in/ui/icons"
import { Input } from "@/adapter/in/ui/input"
import { Popover } from "@/adapter/in/ui/popover"
import { isImeKey } from "@/adapter/in/ui/shortcut"

// Number of candidates listed at once. Beyond that, the user types to narrow them.
const MAX_CANDIDATES = 100

// Up and down arrows move between the input and the candidates. They stop at the ends.
function moveByArrow(event: KeyboardEvent<HTMLElement>) {
  const by = { ArrowDown: 1, ArrowUp: -1 }[event.key]
  if (!by || isImeKey(event.nativeEvent)) return
  const stops = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("input, button"),
  ]
  const at = stops.indexOf(document.activeElement as HTMLElement)
  event.preventDefault()
  stops[at + by]?.focus()
}

// The button that shows the scope read by the map and Published Hosts and reselects it. Pressing it
// opens a name input and candidates.
// A user who cannot list gets no candidates, so they can type a name and confirm with Enter.
export function NamespaceScope({
  title = "Map scope",
  scope,
  namespaces,
  open,
  onOpenChange,
  onChange,
  buttonRef,
}: {
  // What the scope is of. Used as the accessible name.
  title?: string
  // The namespace being read. null means all.
  scope: string | null
  // Candidates
  namespaces: readonly string[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onChange: (scope: string | null) => void
  buttonRef?: Ref<HTMLButtonElement>
}) {
  const [typed, setTyped] = useState("")
  const name = typed.trim().toLowerCase()
  const found = namespaces.filter((namespace) => namespace.includes(name))
  const change = (next: boolean) => {
    // Every time it opens, all candidates can be chosen from
    if (next) setTyped("")
    onOpenChange(next)
  }
  const choose = (next: string | null) => {
    change(false)
    onChange(next)
  }
  const label = scope ?? "All namespaces"
  const row = (text: string, value: string | null) => (
    <li key={value ?? ""}>
      <Button
        variant="ghost"
        size="sm"
        className="w-full justify-start font-normal"
        aria-pressed={scope === value}
        onClick={() => choose(value)}
      >
        <span className="truncate">{text}</span>
      </Button>
    </li>
  )
  return (
    <Popover
      label={title}
      align="start"
      className="w-64"
      open={open}
      onOpenChange={change}
      trigger={
        <Button
          ref={buttonRef}
          variant="outline"
          size="sm"
          className="max-w-56 min-w-24 shrink"
          aria-label={`${title}: ${label}`}
          // Long names are cut off, but title is not set because it would cover the opened input.
          // The full name appears on the map's summary line.
        >
          <NamespaceIcon />
          <span className="truncate">{label}</span>
          <ChevronDownIcon />
        </Button>
      }
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: lets the arrows move between the input and candidate buttons inside */}
      <div className="flex flex-col gap-1" onKeyDown={moveByArrow}>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            // Open the typed name as is. Picking a similar candidate instead would make a user who
            // cannot list open a different namespace.
            if (name !== "") choose(name)
          }}
        >
          <Input
            aria-label="Namespace name"
            placeholder="Namespace name"
            className="h-7"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </form>
        <ul className="flex flex-col gap-0.5">
          {"all namespaces".includes(name) && row("All namespaces", null)}
          {found
            .slice(0, MAX_CANDIDATES)
            .map((namespace) => row(namespace, namespace))}
        </ul>
      </div>
      {found.length > MAX_CANDIDATES && (
        <p className="px-2.5 text-xs text-muted-foreground">
          and {found.length - MAX_CANDIDATES} more. Type to narrow.
        </p>
      )}
      {(name === "" ? namespaces.length === 0 : !found.includes(name)) && (
        <p className="px-2.5 text-xs break-words text-muted-foreground">
          {name === ""
            ? "Type a name and press Enter."
            : `Press Enter to open ${name}.`}
        </p>
      )}
    </Popover>
  )
}
