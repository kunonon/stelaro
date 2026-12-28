import { useEffect, useId, useRef, useState } from "react"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { isImeKey } from "@/adapter/in/ui/shortcut"
import { renameSearch } from "@/domain/saved-search"
import type { SavedSearch } from "@/domain/settings"

interface SavedSearchPanelProps {
  // save names the current search (query). manage renames and deletes.
  mode: "save" | "manage"
  query: string
  searches: SavedSearch[]
  onSave: (name: string) => void
  onRename: (from: string, to: string) => void
  onDelete: (name: string) => void
  onClose: () => void
}

// Frame for saved searches shown below the search box. Buttons cannot be placed on items of the
// suggestion list (listbox), so it is separate.
export function SavedSearchPanel({
  mode,
  query,
  searches,
  onSave,
  onRename,
  onDelete,
  onClose,
}: SavedSearchPanelProps) {
  const id = useId()
  const [name, setName] = useState("")
  // Search being renamed, and the name being typed.
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(
    null,
  )
  const first = useRef<HTMLInputElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  // On opening, move to the name field (Close in manage).
  useEffect(() => {
    const target = first.current ?? close.current
    target?.focus()
  }, [])
  // After renaming, return to that row's Rename. The field being typed in disappears.
  const list = useRef<HTMLUListElement>(null)
  const renamedAt = useRef<number | null>(null)
  const endRename = () => {
    renamedAt.current = searches.findIndex(
      (saved) => saved.name === renaming?.from,
    )
    setRenaming(null)
  }
  useEffect(() => {
    if (renaming !== null || renamedAt.current === null) return
    const row = list.current?.children[renamedAt.current]
    renamedAt.current = null
    const target = row?.querySelector("button") ?? close.current
    target?.focus()
  }, [renaming])
  const trimmed = name.trim()
  const replaces = searches.some((saved) => saved.name === trimmed)
  // Names that cannot be used: empty, and another search's name.
  const unusable =
    renaming !== null &&
    renaming.to.trim() !== renaming.from &&
    renameSearch(searches, renaming.from, renaming.to.trim()) === searches

  return (
    <section
      aria-label="Saved searches"
      className="flex max-h-64 flex-col gap-2 overflow-y-auto border-b px-3 py-2 text-sm"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isImeKey(event.nativeEvent)) return
        event.stopPropagation()
        // While renaming, cancel the rename without closing the frame.
        if (renaming === null) onClose()
        else endRename()
      }}
    >
      {mode === "save" ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (trimmed !== "") onSave(trimmed)
          }}
        >
          <label htmlFor={id} className="font-medium">
            Name
          </label>
          <Input
            ref={first}
            id={id}
            autoComplete="off"
            spellCheck={false}
            className="h-7 w-56"
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <Button type="submit" size="sm" disabled={trimmed === ""}>
            {replaces ? "Replace" : "Save"}
          </Button>
          <Button ref={close} size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <code className="min-w-0 basis-full truncate text-xs text-muted-foreground">
            {query}
          </code>
        </form>
      ) : (
        <>
          <ul ref={list}>
            {searches.map((saved) => (
              <li key={saved.name} className="flex min-h-7 items-center gap-2">
                {renaming?.from === saved.name ? (
                  <form
                    className="flex flex-1 items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault()
                      if (unusable || renaming.to.trim() === "") return
                      onRename(saved.name, renaming.to.trim())
                      endRename()
                    }}
                  >
                    <Input
                      autoFocus
                      aria-label={`New name for ${saved.name}`}
                      autoComplete="off"
                      spellCheck={false}
                      className="h-7 w-56"
                      value={renaming.to}
                      onChange={(event) =>
                        setRenaming({
                          from: saved.name,
                          to: event.currentTarget.value,
                        })
                      }
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={unusable || renaming.to.trim() === ""}
                    >
                      Rename
                    </Button>
                    <Button size="sm" variant="ghost" onClick={endRename}>
                      Cancel
                    </Button>
                    {unusable && renaming.to.trim() !== "" && (
                      <span role="status" className="text-xs">
                        That name is already used.
                      </span>
                    )}
                  </form>
                ) : (
                  <>
                    <span className="max-w-56 truncate font-medium">
                      {saved.name}
                    </span>
                    <code
                      className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                      title={saved.query}
                    >
                      {saved.query}
                    </code>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Rename ${saved.name}`}
                      onClick={() =>
                        setRenaming({ from: saved.name, to: saved.name })
                      }
                    >
                      Rename
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Delete ${saved.name}`}
                      onClick={() => {
                        onDelete(saved.name)
                        // The pressed button disappears with the row.
                        close.current?.focus()
                      }}
                    >
                      Delete
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
          {searches.length === 0 && (
            <p className="text-muted-foreground">No saved searches.</p>
          )}
          <Button
            ref={close}
            size="sm"
            variant="ghost"
            className="self-start"
            onClick={onClose}
          >
            Close
          </Button>
        </>
      )}
    </section>
  )
}
