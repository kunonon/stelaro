import { type ReactNode, use, useEffect, useId, useRef } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { Loading } from "@/adapter/in/components/Loading"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import type { RunWork as Work } from "@/adapter/in/hooks/useRunWork"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { LockIcon } from "@/adapter/in/ui/icons"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { plural } from "@/domain/plural"

const TIME_LIMITS = [
  { seconds: 30, label: "30 seconds" },
  { seconds: 60, label: "1 minute" },
  { seconds: 300, label: "5 minutes" },
]

// of says which Pod's output it is. Regions with the same name are listed, so it goes into the
// accessible name.
function Output({
  label,
  of,
  text,
}: {
  label: string
  of: string
  text: string
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-muted-foreground">{label}</p>
      <section
        aria-label={`${label} of ${of}`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: to scroll and read overflowing output with the keyboard
        tabIndex={0}
        className="max-h-60 overflow-auto rounded-md border px-3 py-2 outline-none focus-visible:ring-3 focus-visible:ring-ring"
      >
        <pre className="font-mono text-xs whitespace-pre-wrap select-text wrap-anywhere">
          {text}
        </pre>
      </section>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 rounded-lg border p-3">
      <h4 className="font-medium wrap-anywhere">{title}</h4>
      {children}
    </section>
  )
}

const Truncated = () => (
  <p className="text-muted-foreground">
    The output was too long, so the rest was dropped.
  </p>
)

const exitText = (code: number | null) =>
  code === null ? "Ended without an exit code" : `Exit code ${code}`

const podsText = ([first, ...others]: string[]) =>
  others.length > 0 ? `${first} and ${others.length} more` : first

// Groups Pods with the same output, and shows those that did not finish and those that could not
// start separately
function Results({ results }: { results: NonNullable<Work["results"]> }) {
  const { outputs, stopped, notStarted, notRun } = results
  return (
    <>
      {outputs.map(({ pods, exitCode, stdout, stderr, truncated }) => (
        <Group
          key={pods[0]}
          title={`${exitText(exitCode)} in ${plural(pods.length, "pod")}`}
        >
          <p className="wrap-anywhere">{pods.join(", ")}</p>
          {stdout && (
            <Output label="Standard output" of={podsText(pods)} text={stdout} />
          )}
          {stderr && (
            <Output label="Standard error" of={podsText(pods)} text={stderr} />
          )}
          {!stdout && !stderr && (
            <p className="text-muted-foreground">No output</p>
          )}
          {truncated && <Truncated />}
        </Group>
      ))}
      {stopped.length > 0 && (
        <Group
          title={`Stopped before the end in ${plural(stopped.length, "pod")}`}
        >
          {stopped.map(({ pod, text, stdout, stderr, truncated }) => (
            <div key={pod} className="flex flex-col gap-1">
              <p className="wrap-anywhere">
                {pod}: {text}
              </p>
              {stdout && (
                <Output label="Standard output" of={pod} text={stdout} />
              )}
              {stderr && (
                <Output label="Standard error" of={pod} text={stderr} />
              )}
              {truncated && <Truncated />}
            </div>
          ))}
        </Group>
      )}
      {notStarted.length > 0 && (
        <Group title={`Could not start in ${plural(notStarted.length, "pod")}`}>
          {notStarted.map(({ pod, text }) => (
            <p key={pod} className="wrap-anywhere">
              {pod}: {text}
            </p>
          ))}
        </Group>
      )}
      {notRun.length > 0 && (
        <Group title={`Not run in ${plural(notRun.length, "pod")}`}>
          <p className="wrap-anywhere">{notRun.join(", ")}</p>
        </Group>
      )}
    </>
  )
}

// The screen for running the same command once in each Pod of a workload. Shows what runs where
// before starting.
export function RunWork({ work }: { work: Work }) {
  const id = useId()
  const lockReason = use(LockReasonContext)
  const { pods, running, stopping, readOnly, results } = work
  const reason = readOnly ? lockReason : work.blocked
  // Stop is removed when done, so return focus to Run
  const runButton = useRef<HTMLButtonElement>(null)
  const stopFocused = useRef(false)
  useEffect(() => {
    if (running) return
    if (stopFocused.current) runButton.current?.focus()
    stopFocused.current = false
  }, [running])
  return (
    <div className="flex min-h-full flex-col gap-4">
      <p className="font-medium wrap-anywhere">{work.question}</p>
      <form
        id={`${id}-form`}
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (reason === null) work.onRun()
        }}
      >
        <div className="min-w-60 flex-1 space-y-1">
          <label htmlFor={`${id}-command`} className="block">
            Command
          </label>
          <Input
            id={`${id}-command`}
            value={work.command}
            placeholder="cat /etc/app/config.yaml"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            className="font-mono"
            disabled={readOnly}
            // So that focus is not lost when started with Enter, the field is read-only while
            // running and keeps focus
            readOnly={running}
            onChange={(event) => work.onCommandChange(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-container`} className="block">
            Container
          </label>
          <NativeSelect
            id={`${id}-container`}
            value={work.container}
            disabled={running}
            onChange={(event) => work.onContainerChange(event.target.value)}
          >
            {work.containers.map((name) => (
              <NativeSelectOption key={name} value={name}>
                {name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-limit`} className="block">
            Time limit
          </label>
          <NativeSelect
            id={`${id}-limit`}
            value={String(work.seconds)}
            disabled={running}
            onChange={(event) =>
              work.onSecondsChange(Number(event.target.value))
            }
          >
            {TIME_LIMITS.map(({ seconds, label }) => (
              <NativeSelectOption key={seconds} value={String(seconds)}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </form>
      <fieldset className="flex flex-col gap-1 rounded-lg border p-3">
        <legend className="px-1 font-medium">Pods</legend>
        {work.reading && <Loading label="Reading pods…" />}
        {work.podsError && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {work.podsError}
          </p>
        )}
        {pods?.length === 0 && (
          <p className="text-muted-foreground">There are no pods</p>
        )}
        {pods?.map(({ uid, name, selected, problem, note }) => (
          <label
            key={uid}
            htmlFor={`${id}-${uid}`}
            className="flex items-baseline gap-2"
          >
            <Checkbox
              id={`${id}-${uid}`}
              checked={selected}
              disabled={problem !== "" || running || readOnly}
              onChange={() => work.onToggle(uid)}
            />
            <span className="min-w-0 wrap-anywhere">
              {name}
              {(problem || note) && (
                <span className="text-muted-foreground">
                  {" "}
                  ({[problem, note].filter(Boolean).join(". ")})
                </span>
              )}
            </span>
          </label>
        ))}
        {work.podsNote && (
          <p className="text-muted-foreground">{work.podsNote}</p>
        )}
        <Button
          variant="outline"
          size="xs"
          className="mt-1 self-start"
          disabled={work.reading || running}
          focusableWhenDisabled
          onClick={work.onReload}
        >
          Reload pods
        </Button>
      </fieldset>
      <ul aria-label="What happens" className="flex flex-col gap-1">
        {work.notes.map((note) => (
          <li key={note} className="wrap-anywhere">
            {note}
          </li>
        ))}
      </ul>
      {/* The in-progress count keeps changing, so only the final text is announced */}
      {running && <Loading label={work.summary} progress={work.progress} />}
      <p role="status" className="empty:-mb-4">
        {!running && work.summary}
      </p>
      {results && <Results results={results} />}
      <div className="sticky -bottom-4 z-10 -mx-4 mt-auto -mb-4 flex flex-wrap items-center gap-2 border-t bg-background px-4 py-2">
        {running ? (
          <Button
            variant="outline"
            size="sm"
            disabled={stopping}
            focusableWhenDisabled
            onClick={() => {
              stopFocused.current = true
              work.onStop()
            }}
          >
            {stopping ? "Stopping…" : "Stop"}
          </Button>
        ) : (
          <Button variant="outline" size="sm" onClick={work.onCancel}>
            {results ? "Close" : "Cancel"}
          </Button>
        )}
        <DisabledHint
          reason={reason}
          icon={readOnly && <LockIcon className="size-3" />}
        >
          <Button
            ref={runButton}
            type="submit"
            form={`${id}-form`}
            size="sm"
            disabled={reason !== null}
            focusableWhenDisabled
          >
            {readOnly && <LockIcon />}
            Run command
          </Button>
        </DisabledHint>
      </div>
    </div>
  )
}
