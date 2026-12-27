import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { Button } from "@/adapter/in/ui/button"

// The button that leaves only the selection and related peers on the map. While on, text about the
// peers not left is added.
export function RelatedControl({
  on,
  blocked,
  notes,
  onChange,
}: {
  // Whether it is filtering by the current selection
  on: boolean
  // Why it cannot be pressed. null if it can.
  blocked: string | null
  notes: readonly string[]
  onChange: (on: boolean) => void
}) {
  const disabled = !on && blocked !== null
  return (
    <div className="flex flex-col items-start gap-1 px-3 pb-2">
      <DisabledHint reason={disabled ? blocked : null}>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          focusableWhenDisabled
          onClick={() => onChange(!on)}
        >
          {on ? "Show all" : "Show only related"}
        </Button>
      </DisabledHint>
      {on && notes.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </div>
  )
}
