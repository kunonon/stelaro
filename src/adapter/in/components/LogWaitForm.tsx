import { useState } from "react"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { isImeKey } from "@/adapter/in/ui/shortcut"

// Row for entering a word to wait for in the log. Enter starts waiting and Escape stops.
export function LogWaitForm({
  disabled,
  onStart,
  onClose,
}: {
  // Reason waiting became impossible while it was open.
  disabled: string | null
  onStart: (text: string) => void
  onClose: () => void
}) {
  const [text, setText] = useState("")
  const wanted = text.trim()
  return (
    <form
      className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        if (wanted === "" || disabled !== null) return
        onStart(wanted)
        onClose()
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isImeKey(event.nativeEvent)) return
        // Do not close the pane too.
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
    >
      <Input
        autoFocus
        aria-label="Text to wait for"
        placeholder="Text to wait for"
        className="h-7 min-w-40 flex-1"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <Button
        type="submit"
        size="xs"
        disabled={wanted === "" || disabled !== null}
        focusableWhenDisabled
      >
        Notify me
      </Button>
      <Button type="button" size="xs" variant="ghost" onClick={onClose}>
        Cancel
      </Button>
      <p className="basis-full text-xs text-muted-foreground">
        {disabled ??
          "Notifies you once, on the first new line that contains this text. Case is ignored."}
      </p>
    </form>
  )
}
