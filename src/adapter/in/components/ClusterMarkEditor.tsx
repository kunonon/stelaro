import { type FormEvent, useId, useRef, useState } from "react"
import { ClusterMark } from "@/adapter/in/components/ClusterMark"
import {
  MARK_COLOR_NAMES,
  MARK_FILLS,
  type Mark,
} from "@/adapter/in/components/cluster-mark"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import {
  CLUSTER_COLORS,
  type ClusterColor,
  type SavedCluster,
} from "@/domain/saved-cluster"

const NAME_LIMIT = 20

// Field for setting the connection mark. Placed at the end of Connection Details.
export function ClusterMarkEditor({
  mark,
  others,
  temporary,
  onChange,
}: {
  mark: Mark | null
  // Marks on connections with the same context name but a different API server.
  others: SavedCluster[]
  // Connection from a pasted kubeconfig. Not saved to the settings file.
  temporary: boolean
  onChange: (mark: Mark | null) => void
}) {
  const nameId = useId()
  const colorId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(mark?.name ?? "")
  const [color, setColor] = useState<ClusterColor>(mark?.color ?? "blue")
  const [notice, setNotice] = useState("")
  const trimmed = name.trim()
  const same = mark?.name === trimmed && mark.color === color

  const apply = (next: Mark | null, done: string) => {
    onChange(next)
    setName(next?.name ?? "")
    if (next) setColor(next.color)
    setNotice(done)
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (trimmed && !same) apply({ name: trimmed, color }, "Mark saved")
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2 border-t pt-2">
      <div className="flex items-center gap-2">
        <h3 className="text-xs text-muted-foreground">Mark</h3>
        {mark && <ClusterMark mark={mark} />}
      </div>
      <p className="text-xs text-muted-foreground">
        Shown on the tab, next to Save, and in questions before a change.
        {temporary && " Kept until this tab closes."}
      </p>
      {/* It may be a different cluster that merely has the same name, so do not say the API
          server changed. Keep the original mark. */}
      {mark === null &&
        others.map(
          (other) =>
            other.mark && (
              <div key={other.server} className="flex items-start gap-2">
                <p className="min-w-0 flex-1 wrap-anywhere">
                  The mark {other.mark.name} is saved for another API server
                  with the same context name ({other.server}), so it is not used
                  here.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    // Pressing removes this line, so move to the name field.
                    input.current?.focus()
                    apply(other.mark, "Mark saved")
                  }}
                >
                  Use it here
                </Button>
              </div>
            ),
        )}
      <label htmlFor={nameId} className="text-xs font-medium">
        Name
      </label>
      <Input
        id={nameId}
        ref={input}
        value={name}
        maxLength={NAME_LIMIT}
        placeholder="PROD"
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          setName(event.currentTarget.value)
          setNotice("")
        }}
      />
      <span id={colorId} className="text-xs font-medium">
        Color
      </span>
      {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, named from the adjacent text */}
      <div role="group" aria-labelledby={colorId} className="flex gap-1">
        {CLUSTER_COLORS.map((entry) => (
          <Button
            key={entry}
            type="button"
            size="xs"
            variant={entry === color ? "secondary" : "outline"}
            aria-pressed={entry === color}
            onClick={() => {
              setColor(entry)
              setNotice("")
            }}
          >
            <span
              aria-hidden="true"
              className={`size-2.5 rounded-full ${MARK_FILLS[entry]}`}
            />
            {MARK_COLOR_NAMES[entry]}
          </Button>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Button
          type="submit"
          size="xs"
          disabled={!trimmed || same}
          focusableWhenDisabled
        >
          Save mark
        </Button>
        {mark && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              input.current?.focus()
              apply(null, "Mark removed")
            }}
          >
            Remove mark
          </Button>
        )}
        <span role="status" className="text-xs text-muted-foreground">
          {notice}
        </span>
      </div>
    </form>
  )
}
