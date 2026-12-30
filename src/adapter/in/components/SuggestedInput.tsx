import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"

// Named input field with suggestions that are entered into it when pressed (images, namespaces).
export function SuggestedInput({
  id,
  label,
  value,
  placeholder,
  suggestions,
  onChange,
}: {
  id: string
  label: string
  value: string
  // Value used when empty. Without it, cannot proceed while empty.
  placeholder?: string
  suggestions: readonly string[]
  onChange: (value: string) => void
}) {
  const offered = suggestions.filter((entry) => entry !== value.trim())
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <Input
        id={id}
        placeholder={placeholder}
        value={value}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {offered.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {offered.map((entry) => (
            <Button
              key={entry}
              variant="outline"
              size="xs"
              aria-label={`Use ${label.toLowerCase()} ${entry}`}
              className="max-w-full"
              onClick={() => {
                // Pressing removes it from the suggestions, so move to the field it was entered
                // into.
                document.getElementById(id)?.focus()
                onChange(entry)
              }}
            >
              <span className="truncate">{entry}</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
