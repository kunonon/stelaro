import { useId, useRef, useState } from "react"
import { SettingsSection } from "@/adapter/in/components/settings/SettingsSection"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { Textarea } from "@/adapter/in/ui/textarea"
import { linkKindOf, templateProblem } from "@/domain/link-template"
import type { SavedLink } from "@/domain/settings"

interface Draft {
  label: string
  url: string
  // One per line
  kinds: string
  contexts: string
}

const EMPTY: Draft = { label: "", url: "", kinds: "", contexts: "" }

const linesOf = (written: string) => [
  ...new Set(
    written
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  ),
]

// Turns the field contents into the saved shape. If it cannot be saved, returns the reason and the
// field to fix.
function linkOf(
  draft: Draft,
): { link: SavedLink } | { problem: string; field: keyof Draft } {
  const label = draft.label.trim()
  if (!label) return { problem: "Enter a display name.", field: "label" }
  const url = draft.url.trim()
  const problem = templateProblem(url)
  if (problem) return { problem, field: "url" }
  const kinds: string[] = []
  for (const written of linesOf(draft.kinds)) {
    const kind = linkKindOf(written)
    if (!kind)
      return {
        problem: `Unknown kind "${written}". Write it as group/Kind without the version, such as apps/Deployment or /Pod.`,
        field: "kinds",
      }
    kinds.push(kind)
  }
  return {
    link: {
      label,
      url,
      // Different spellings (Pod and /pod) can be the same kind
      kinds: [...new Set(kinds)],
      contexts: linesOf(draft.contexts),
    },
  }
}

const scopeText = ({ kinds, contexts }: SavedLink) =>
  `${kinds.length > 0 ? kinds.join(", ") : "All kinds"} · ${
    contexts.length > 0 ? contexts.join(", ") : "All contexts"
  }`

// The list of URL templates to external screens shown under "Links" in the detail pane's Actions
export function Links({
  links,
  onChange,
}: {
  links: readonly SavedLink[]
  // Builds the next list from the latest
  onChange: (make: (latest: SavedLink[]) => SavedLink[]) => void
}) {
  const id = useId()
  const name = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(EMPTY)
  // Position of the row being edited. null when adding.
  const [editing, setEditing] = useState<number | null>(null)
  const [error, setError] = useState<{
    problem: string
    field: keyof Draft
  } | null>(null)
  const reset = () => {
    setDraft(EMPTY)
    setEditing(null)
    setError(null)
  }
  const save = () => {
    const made = linkOf(draft)
    if ("problem" in made) return setError(made)
    onChange((latest) =>
      editing === null
        ? [...latest, made.link]
        : latest.map((link, at) => (at === editing ? made.link : link)),
    )
    reset()
    name.current?.focus()
  }
  const field = (
    key: keyof Draft,
    label: string,
    placeholder: string,
    multiline = false,
  ) => {
    const invalid = error?.field === key
    const control = {
      id: `${id}-${key}`,
      value: draft[key],
      placeholder,
      spellCheck: false,
      autoComplete: "off",
      "aria-invalid": invalid || undefined,
      "aria-describedby": invalid ? `${id}-error` : undefined,
      onChange: (event: { currentTarget: { value: string } }) => {
        const { value } = event.currentTarget
        setDraft((now) => ({ ...now, [key]: value }))
        setError(null)
      },
    }
    return (
      <div>
        <label htmlFor={control.id} className="text-xs font-medium">
          {label}
        </label>
        {multiline ? (
          <Textarea {...control} />
        ) : (
          <Input ref={key === "label" ? name : undefined} {...control} />
        )}
        {invalid && (
          <p
            id={`${id}-error`}
            role="alert"
            className="pt-1 text-xs text-destructive"
          >
            {error.problem}
          </p>
        )}
      </div>
    )
  }
  return (
    <SettingsSection title="Links">
      <div className="space-y-3 rounded-lg border px-4 py-3">
        <div>
          <p className="text-sm font-medium">Links to other tools</p>
          <p className="text-xs text-muted-foreground">
            Shown under Links in the Actions menu of a resource. {"{namespace}"}
            , {"{name}"}, and {"{label:app.kubernetes.io/name}"} are replaced
            with the values of the resource. They can't be used in the host part
            of the URL. Do not put tokens or passwords in the URL. It is saved
            in the settings file.
          </p>
        </div>
        {links.length > 0 && (
          <ul aria-label="Links" className="space-y-2">
            {links.map((link, at) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: entries can share a display name
                key={at}
                className="flex items-start gap-2 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <p className="wrap-anywhere">{link.label}</p>
                  <p className="font-mono text-xs wrap-anywhere">{link.url}</p>
                  <p className="text-xs wrap-anywhere text-muted-foreground">
                    {scopeText(link)}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="xs"
                  aria-label={`Edit ${link.label}`}
                  onClick={() => {
                    setEditing(at)
                    setError(null)
                    setDraft({
                      label: link.label,
                      url: link.url,
                      kinds: link.kinds.join("\n"),
                      contexts: link.contexts.join("\n"),
                    })
                    name.current?.focus()
                  }}
                >
                  Edit
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  aria-label={`Remove ${link.label}`}
                  onClick={() => {
                    // Pressing removes this row. The position of the edited row would shift, so the
                    // fields are cleared.
                    reset()
                    name.current?.focus()
                    onChange((latest) =>
                      latest.filter((_, other) => other !== at),
                    )
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          {field("label", "Display name", "Dashboards")}
          {field(
            "url",
            "URL",
            "https://grafana.example.com/d/abc?var-namespace={namespace}",
          )}
          {field(
            "kinds",
            "Kinds (one per line, empty for all)",
            "apps/Deployment",
            true,
          )}
          {field(
            "contexts",
            "Contexts (one per line, empty for all)",
            "prod",
            true,
          )}
          <div className="flex gap-2">
            <Button type="submit" variant="outline">
              {editing === null ? "Add link" : "Save link"}
            </Button>
            {editing !== null && (
              <Button type="button" variant="ghost" onClick={reset}>
                Cancel
              </Button>
            )}
          </div>
        </form>
      </div>
    </SettingsSection>
  )
}
