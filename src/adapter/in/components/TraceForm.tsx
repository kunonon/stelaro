import { useId } from "react"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"

// The input for a destination or URL and the trace button. A note below the input says that pasted
// credentials and queries are not kept.
export function TraceForm({
  label,
  placeholder,
  hint,
  text,
  problem,
  loading,
  onTextChange,
  onTrace,
}: {
  label: string
  placeholder: string
  hint: string
  text: string
  problem: string
  loading: boolean
  onTextChange: (text: string) => void
  onTrace: () => void
}) {
  const id = useId()
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (text.trim() !== "" && !loading) onTrace()
      }}
    >
      <label htmlFor={id}>{label}</label>
      <div className="flex gap-2">
        <Input
          id={id}
          value={text}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={problem !== ""}
          aria-describedby={`${id}-hint ${id}-problem`}
          className="min-w-0 flex-1 font-mono text-xs"
          onChange={(event) => onTextChange(event.currentTarget.value)}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={text.trim() === "" || loading}
          focusableWhenDisabled
        >
          Trace
        </Button>
      </div>
      <p id={`${id}-hint`} className="text-muted-foreground">
        {hint}
      </p>
      <p
        id={`${id}-problem`}
        role="status"
        className="text-destructive empty:sr-only"
      >
        {problem}
      </p>
    </form>
  )
}
