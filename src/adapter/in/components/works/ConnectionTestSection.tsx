import { use, useId } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { LeavingButton } from "@/adapter/in/components/forwards/LeavingButton"
import { Loading } from "@/adapter/in/components/Loading"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import { TestRows } from "@/adapter/in/components/works/TestRows"
import type { ConnectionTest } from "@/adapter/in/hooks/useConnectionTest"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { TOOLS_NOTE } from "@/domain/connection-test"
import { plural } from "@/domain/plural"
import { servicePortLabel } from "@/domain/service-ports"

// A section that actually tries connecting from inside a Pod to a Service. Shows everything it will
// run and runs only when pressed.
export function ConnectionTestSection({ test }: { test: ConnectionTest }) {
  const id = useId()
  const lockReason = use(LockReasonContext)
  const { plan, rows, progress } = test
  const blocked = test.readOnly ? lockReason : test.blocked
  const running = progress !== null
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-2 border-t pt-4"
    >
      <h3
        id={`${id}-title`}
        tabIndex={-1}
        className="font-semibold outline-none"
      >
        Test from this pod
      </h3>
      <p className="text-muted-foreground">
        This runs commands in a container of this pod and connects for real.
      </p>
      <form
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          event.preventDefault()
          if (test.service.trim() !== "" && !test.finding && !running)
            test.onFind()
        }}
      >
        <label htmlFor={`${id}-service`}>Service</label>
        <div className="flex gap-2">
          <Input
            id={`${id}-service`}
            value={test.service}
            placeholder="api or api.shop"
            spellCheck={false}
            autoComplete="off"
            readOnly={running}
            aria-invalid={test.problem !== ""}
            aria-describedby={`${id}-problem`}
            className="min-w-0 flex-1 font-mono text-xs"
            onChange={(event) =>
              test.onServiceChange(event.currentTarget.value)
            }
          />
          <Button
            type="submit"
            variant="outline"
            disabled={test.service.trim() === "" || test.finding || running}
            focusableWhenDisabled
          >
            Show test
          </Button>
        </div>
        <p
          id={`${id}-problem`}
          role="status"
          className="text-destructive empty:sr-only"
        >
          {test.problem}
        </p>
      </form>
      {test.finding && <Loading label="Reading the Service…" />}
      {test.error && !test.finding && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {test.error}
        </p>
      )}
      {plan && !test.finding && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {plan.ports.length > 0 && (
              <div className="flex items-center gap-2">
                <label htmlFor={`${id}-port`}>Port</label>
                <NativeSelect
                  id={`${id}-port`}
                  value={String(plan.port)}
                  disabled={running}
                  onChange={(event) =>
                    plan.onPortChange(Number(event.currentTarget.value))
                  }
                >
                  {plan.ports.map((port) => (
                    <NativeSelectOption key={port.port} value={port.port}>
                      {port.name
                        ? `${port.port} (${servicePortLabel(port)})`
                        : port.port}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}
            {plan.containers.length > 0 && (
              <div className="flex items-center gap-2">
                <label htmlFor={`${id}-container`}>Container</label>
                <NativeSelect
                  id={`${id}-container`}
                  value={plan.container}
                  disabled={running}
                  onChange={(event) =>
                    plan.onContainerChange(event.currentTarget.value)
                  }
                >
                  {plan.containers.map((name) => (
                    <NativeSelectOption key={name} value={name}>
                      {name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}
          </div>
          {rows === null && (
            <>
              <p>
                {`Runs in container ${plan.container || "—"} one after another, for ${plan.title}:`}
              </p>
              <ol
                aria-label="Commands to run"
                className="flex flex-col gap-1 rounded-md border px-3 py-2"
              >
                {plan.checks.map(({ key, step, command }) => (
                  <li key={key} className="flex flex-wrap gap-x-3">
                    <span className="min-w-48 text-muted-foreground">
                      {step}
                    </span>
                    <code className="font-mono text-xs select-text wrap-anywhere">
                      {command}
                    </code>
                  </li>
                ))}
              </ol>
              <p className="text-muted-foreground">{TOOLS_NOTE}</p>
            </>
          )}
          {plan.notes.map((note) => (
            <p key={note} className="wrap-anywhere text-muted-foreground">
              {note}
            </p>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <DisabledHint reason={blocked}>
              <Button
                disabled={blocked !== null}
                focusableWhenDisabled
                onClick={test.onRun}
              >
                {rows === null || running
                  ? `Run ${plural(plan.checks.length, "check")}`
                  : "Run again"}
              </Button>
            </DisabledHint>
            {running && (
              <>
                <LeavingButton
                  to="heading"
                  variant="outline"
                  disabled={test.stopping}
                  focusableWhenDisabled
                  onClick={test.onStop}
                >
                  Stop
                </LeavingButton>
                <Loading
                  label={test.stopping ? "Stopping…" : "Testing…"}
                  progress={progress}
                />
              </>
            )}
          </div>
        </>
      )}
      {rows && <TestRows label="Results from this pod" rows={rows} />}
      {!running && rows?.some(({ state }) => state === "notTested") && (
        <p className="text-muted-foreground">
          To test from a container that has the tools, choose another one, or
          add one with Debug in the Terminal tab.
        </p>
      )}
    </section>
  )
}
