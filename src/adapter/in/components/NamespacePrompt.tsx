import { type Ref, useState } from "react"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"

export interface NamespacePromptProps {
  // Guidance shown above the field.
  hint: string
  // Opens that namespace with Enter or the button.
  onOpen: (namespace: string) => void
}

// Field for typing a name to open one namespace when reading all namespaces was rejected.
// Kubernetes has no API that lists the namespaces you can read, so the user types the name.
export function NamespacePrompt({
  hint,
  onOpen,
  formRef,
}: NamespacePromptProps & { formRef?: Ref<HTMLFormElement> }) {
  const [name, setName] = useState("")
  return (
    <form
      ref={formRef}
      className="flex shrink-0 flex-col items-start gap-2 px-3 pb-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault()
        const wanted = name.trim()
        if (wanted !== "") onOpen(wanted)
      }}
    >
      <p className="break-words text-muted-foreground">{hint}</p>
      <div className="flex w-full max-w-sm items-center gap-2">
        <Input
          aria-label="Namespace name"
          placeholder="Namespace name"
          className="h-7"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" variant="outline" size="sm">
          Open namespace
        </Button>
      </div>
    </form>
  )
}
