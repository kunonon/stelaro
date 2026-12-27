import { useId, useRef, useState } from "react"
import { SettingsSection } from "@/adapter/in/components/settings/SettingsSection"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { DEFAULT_DEBUG_IMAGE } from "@/domain/debug-profile"

// The list of images used for Debug containers. The first is the default and they appear as
// candidates on the Debug screen.
export function DebugImages({
  images,
  onChange,
}: {
  images: readonly string[]
  // Builds the next list from the latest
  onChange: (make: (latest: string[]) => string[]) => void
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [written, setWritten] = useState("")
  const [error, setError] = useState("")
  const add = () => {
    const image = written.trim()
    if (image === "" || images.includes(image)) {
      setError(
        image === ""
          ? "Enter an image name."
          : `${image} is already in the list.`,
      )
      input.current?.focus()
      return
    }
    onChange((latest) => [...latest.filter((other) => other !== image), image])
    setWritten("")
    setError("")
  }
  return (
    <SettingsSection title="Debug">
      <div className="space-y-3 rounded-lg border px-4 py-3">
        <div>
          <p className="text-sm font-medium">Debug images</p>
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            Images to choose from when you add a debug container to a pod. The
            first one is the default. If the list is empty,{" "}
            {DEFAULT_DEBUG_IMAGE} is used.
          </p>
        </div>
        {images.length > 0 && (
          <ul aria-label="Debug images" className="space-y-1">
            {images.map((image, at) => (
              <li key={image} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 font-mono text-xs wrap-anywhere">
                  {image}
                </span>
                {at === 0 ? (
                  <span className="text-xs text-muted-foreground">Default</span>
                ) : (
                  <Button
                    variant="outline"
                    size="xs"
                    aria-label={`Make ${image} the default`}
                    onClick={() => {
                      // Pressing removes this button
                      input.current?.focus()
                      onChange((latest) => [
                        image,
                        ...latest.filter((other) => other !== image),
                      ])
                    }}
                  >
                    Make default
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="xs"
                  aria-label={`Remove ${image}`}
                  onClick={() => {
                    input.current?.focus()
                    onChange((latest) =>
                      latest.filter((other) => other !== image),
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
          className="flex items-start gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            add()
          }}
        >
          <div className="flex-1">
            <Input
              ref={input}
              aria-label="Image to add"
              placeholder="registry.example.com/tools:1.0"
              value={written}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={error !== "" || undefined}
              aria-describedby={error ? `${id}-error` : `${id}-hint`}
              onChange={(event) => {
                setWritten(event.currentTarget.value)
                setError("")
              }}
            />
            {error && (
              <p
                id={`${id}-error`}
                role="alert"
                className="pt-1 text-xs text-destructive"
              >
                {error}
              </p>
            )}
          </div>
          <Button type="submit" variant="outline">
            Add
          </Button>
        </form>
      </div>
    </SettingsSection>
  )
}
