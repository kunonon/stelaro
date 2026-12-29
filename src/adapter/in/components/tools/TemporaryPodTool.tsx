import { type ReactNode, useId, useState } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import { SuggestedInput } from "@/adapter/in/components/SuggestedInput"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { isImeKey } from "@/adapter/in/ui/shortcut"
import { Textarea } from "@/adapter/in/ui/textarea"
import {
  type EnvironmentKind,
  joinCommand,
  type RunPodFields,
  splitCommand,
} from "@/domain/run-pod"

const sameWords = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((word, at) => word === b[at])

// The content of Run Temporary Pod. The fields above read and rewrite the YAML below. Editing the
// YAML also changes the field values.
export function TemporaryPodTool({
  question,
  hours,
  fields,
  images,
  fieldError,
  error,
  creating,
  onChange,
  editor,
}: {
  question: string
  // The text of the time until it stops
  hours: string
  // null while the body cannot be read
  fields: RunPodFields | null
  images: readonly string[]
  // Why the field value could not be written to the body
  fieldError: string
  // Why creation failed
  error: string
  // What is being done during creation. Empty if not creating.
  creating: string
  onChange: (change: Partial<RunPodFields>) => void
  editor: ReactNode
}) {
  const id = useId()
  // So that quotes and spaces being typed are not lost, show the typed characters while they mean
  // the same as the body
  const [typed, setTyped] = useState("")
  const [kind, setKind] = useState<EnvironmentKind>("ConfigMap")
  const [name, setName] = useState("")
  const command = fields?.command ?? []
  const shownCommand = sameWords(splitCommand(typed), command)
    ? typed
    : joinCommand(command)
  const environment = fields?.environment ?? []
  const add = () => {
    const wanted = name.trim()
    if (!wanted) return
    if (
      !environment.some((entry) => entry.kind === kind && entry.name === wanted)
    )
      onChange({ environment: [...environment, { kind, name: wanted }] })
    setName("")
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="max-h-[50%] shrink-0 space-y-3 overflow-y-auto border-b px-3 py-2 text-sm">
        <div className="space-y-1">
          <p className="font-medium wrap-anywhere">{question}</p>
          <p>
            The terminal attaches to the pod when it starts. The pod is deleted
            when you disconnect or close the cluster tab. It stays if the
            connection is lost or you make the tab read-only. {hours}
          </p>
        </div>
        <fieldset
          disabled={fields === null || creating !== ""}
          className="grid grid-cols-2 gap-3"
        >
          <SuggestedInput
            id={`${id}-image`}
            label="Image"
            value={fields?.image ?? ""}
            suggestions={images}
            onChange={(image) => onChange({ image })}
          />
          <div className="space-y-1">
            <label htmlFor={`${id}-command`} className="font-medium">
              Command
            </label>
            {/* A single-line input would drop the line breaks inside an argument. rows is for
                WebKit older than Safari 26.2, which has no field-sizing. */}
            <Textarea
              id={`${id}-command`}
              rows={Math.min(4, shownCommand.split("\n").length)}
              className="max-h-24 min-h-8 py-1"
              placeholder="From the image"
              value={shownCommand}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                setTyped(event.currentTarget.value)
                onChange({ command: splitCommand(event.currentTarget.value) })
              }}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-account`} className="font-medium">
              ServiceAccount
            </label>
            <Input
              id={`${id}-account`}
              placeholder="default"
              value={fields?.serviceAccount ?? ""}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) =>
                onChange({ serviceAccount: event.currentTarget.value.trim() })
              }
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-environment`} className="font-medium">
              Environment from
            </label>
            <div className="flex gap-1.5">
              <NativeSelect
                aria-label="Kind of the environment source"
                className="shrink-0"
                value={kind}
                onChange={(event) =>
                  setKind(event.currentTarget.value as EnvironmentKind)
                }
              >
                <NativeSelectOption value="ConfigMap">
                  ConfigMap
                </NativeSelectOption>
                <NativeSelectOption value="Secret">Secret</NativeSelectOption>
              </NativeSelect>
              <Input
                id={`${id}-environment`}
                placeholder="Name"
                value={name}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setName(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !isImeKey(event.nativeEvent))
                    add()
                }}
              />
              <Button
                variant="outline"
                disabled={name.trim() === ""}
                focusableWhenDisabled
                onClick={add}
              >
                Add
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              The pod refers to it by name. This app does not read its values.
            </p>
            {environment.length > 0 && (
              <ul className="space-y-1">
                {environment.map((entry) => (
                  <li
                    key={`${entry.kind}/${entry.name}`}
                    className="flex items-center gap-2"
                  >
                    <span className="min-w-0 wrap-anywhere">
                      {entry.kind} {entry.name}
                    </span>
                    <Button
                      variant="outline"
                      size="xs"
                      aria-label={`Remove ${entry.kind} ${entry.name}`}
                      onClick={() => {
                        // Pressing removes the whole row
                        document.getElementById(`${id}-environment`)?.focus()
                        onChange({
                          environment: environment.filter(
                            (other) => other !== entry,
                          ),
                        })
                      }}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </fieldset>
        {fieldError && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {fieldError}
          </p>
        )}
        {error && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {error}
          </p>
        )}
        {creating && (
          <p>
            <Loading label={creating} />
          </p>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{editor}</div>
    </div>
  )
}
