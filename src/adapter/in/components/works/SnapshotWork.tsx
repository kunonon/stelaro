import { useId } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { Loading } from "@/adapter/in/components/Loading"
import type { SnapshotWork as Work } from "@/adapter/in/hooks/useSnapshotWork"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"

// The screen for choosing the name and class of the snapshot to take. If the class list cannot be
// read, the field is written by hand.
export function SnapshotWork({ work }: { work: Work }) {
  const id = useId()
  const { classes, blocked } = work
  return (
    <form
      className="max-w-xl space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        work.onOpen()
      }}
    >
      <div className="space-y-1">
        <label htmlFor={`${id}-name`} className="font-medium">
          Snapshot name
        </label>
        <Input
          id={`${id}-name`}
          value={work.name}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => work.onNameChange(event.currentTarget.value)}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor={`${id}-class`} className="font-medium">
          VolumeSnapshotClass
        </label>
        {classes || work.reading ? (
          <NativeSelect
            id={`${id}-class`}
            className="w-full"
            disabled={!classes?.length}
            value={work.className}
            onChange={(event) =>
              work.onClassNameChange(event.currentTarget.value)
            }
          >
            {classes && classes.length > 0 && !work.className && (
              <NativeSelectOption value="">Choose a class</NativeSelectOption>
            )}
            {classes?.map(({ name, driver, isDefault }) => (
              <NativeSelectOption key={name} value={name}>
                {`${name} (${driver}${isDefault ? ", default" : ""})`}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : (
          <Input
            id={`${id}-class`}
            value={work.className}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) =>
              work.onClassNameChange(event.currentTarget.value)
            }
          />
        )}
      </div>
      <div className="space-y-2 wrap-anywhere">
        {work.reading && <Loading label="Reading VolumeSnapshotClasses…" />}
        {work.notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        {work.policy && <p>{work.policy}</p>}
        <p>
          This opens a manifest for a VolumeSnapshot of {work.claim}. Nothing is
          created until you press Create.
        </p>
      </div>
      <DisabledHint reason={blocked}>
        <Button
          type="submit"
          size="sm"
          disabled={blocked !== null}
          focusableWhenDisabled
        >
          Open the manifest
        </Button>
      </DisabledHint>
    </form>
  )
}
