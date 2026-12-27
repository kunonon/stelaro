import { useId, useState } from "react"
import { useCopyNotice } from "@/adapter/in/components/copy-notice"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { ForwardFailure } from "@/adapter/in/components/forwards/ForwardFailure"
import { LeavingButton } from "@/adapter/in/components/forwards/LeavingButton"
import { Loading } from "@/adapter/in/components/Loading"
import type {
  LocalForwardLine,
  LocalVariableLine,
  RunLocallyWork as Work,
} from "@/adapter/in/hooks/useRunLocallyWork"
import { Button } from "@/adapter/in/ui/button"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { Spinner } from "@/adapter/in/ui/spinner"
import { plural } from "@/domain/plural"

// A ConfigMap sometimes holds an entire config file as one value
const VALUE_LIMIT = 300
const shortened = (value: string) =>
  value.length > VALUE_LIMIT
    ? `${value.slice(0, VALUE_LIMIT)}… (${value.length.toLocaleString("en-US")} characters)`
    : value

// The screen that starts forwards to the Services a workload's environment variables point to, then
// lets the user check and copy the values rewritten to local ports
export function RunLocallyWork({
  work,
  denied,
  onCopy,
}: {
  work: Work
  // Why it is known that permission to forward to a Pod is missing. null if none.
  denied: string | null
  onCopy: (text: string) => Promise<void>
}) {
  const id = useId()
  const { notice, write } = useCopyNotice(onCopy)
  const { variables, forwards, file, containers } = work
  const left = variables.filter(({ waiting }) => waiting.length > 0).length
  const unknown = variables.filter(({ value }) => value === null).length
  // The permission answer is for this workload's namespace. Services in other namespaces are asked
  // of the API server on start.
  const deniedOf = ({ namespace }: LocalForwardLine) =>
    namespace === work.namespace ? denied : null
  const waiting = forwards.filter(
    ({ localPort, starting }) => localPort === null && !starting,
  )
  const startable = waiting.filter((forward) => deniedOf(forward) === null)
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground">
        Environment variables for running this workload on this computer. Hosts
        of Services become 127.0.0.1 once a forward is running. A server that
        checks its TLS certificate name or the Host header may still refuse the
        connection.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {containers.length > 1 && (
          <>
            <label htmlFor={`${id}-container`}>Container</label>
            <NativeSelect
              id={`${id}-container`}
              size="sm"
              value={work.container}
              onChange={(event) => work.onContainerChange(event.target.value)}
            >
              {containers.map(({ name, role }) => (
                <NativeSelectOption key={name} value={name}>
                  {role === "container" ? name : `${name} (${role})`}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={work.loading}
          focusableWhenDisabled
          onClick={work.onReadAgain}
        >
          Read again
        </Button>
        {/* The element is always present so that it is announced */}
        <span role="status">
          {work.loading && (
            <span className="inline-flex items-center gap-2 text-muted-foreground">
              <Spinner className="size-3.5" /> Reading…
            </span>
          )}
        </span>
      </div>
      {work.error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {work.error}
        </p>
      )}
      {work.note && <p>{work.note}</p>}

      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h4 className="flex-1 font-medium">Services it connects to</h4>
          {forwards.length > 1 && (
            <DisabledHint
              reason={
                waiting.length > 0 && startable.length === 0 ? denied : null
              }
            >
              <Button
                variant="outline"
                size="xs"
                disabled={startable.length === 0}
                focusableWhenDisabled
                onClick={() => work.onForwardAll(startable)}
              >
                Forward all
              </Button>
            </DisabledHint>
          )}
        </div>
        {forwards.length === 0 ? (
          // When it could not be read, the reason is shown above
          !work.error && (
            <p className="wrap-anywhere text-muted-foreground">
              {work.loading
                ? "Reading…"
                : work.unchecked
                  ? `Can't check which variables point to Services: ${work.unchecked}`
                  : variables.some(({ original }) => original === null)
                    ? "No variable with a known value points to a Service in a form that can be rewritten."
                    : "No variable points to a Service in a form that can be rewritten."}
            </p>
          )
        ) : (
          <ul
            aria-label="Services to forward"
            className="flex flex-col divide-y"
          >
            {forwards.map((forward) => (
              <ServiceLine
                key={forward.key}
                forward={forward}
                ownNamespace={work.namespace}
                denied={deniedOf(forward)}
              />
            ))}
          </ul>
        )}
      </div>

      <section className="flex flex-col gap-2">
        <h4 tabIndex={-1} className="font-medium outline-none">
          Variables
        </h4>
        {variables.length === 0 ? (
          !work.loading &&
          !work.error && (
            <p className="text-muted-foreground">
              No environment variables are set in the manifest.
            </p>
          )
        ) : (
          <ul aria-label="Variables" className="flex flex-col divide-y">
            {variables.map((variable) => (
              <VariableLine key={variable.name} variable={variable} />
            ))}
          </ul>
        )}
      </section>

      {variables.length > 0 && (
        <div className="sticky -bottom-4 -mx-4 -mb-4 flex flex-col gap-1.5 border-t bg-popover px-4 py-3">
          {left > 0 && (
            <p>
              {plural(left, "variable")} still {left === 1 ? "points" : "point"}{" "}
              inside the cluster. Start the forwards first.
            </p>
          )}
          {unknown > 0 && (
            <p>
              {plural(unknown, "variable")} without a known value will be copied
              as {unknown === 1 ? "a comment" : "comments"}.
            </p>
          )}
          {file.ambiguous.length > 0 && (
            <p className="wrap-anywhere">
              Check how your tool reads these values, because they contain both
              kinds of quotes or escaped characters: {file.ambiguous.join(", ")}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => write(file.text, "Copied")}>
              Copy as .env
            </Button>
            <span
              role="status"
              className={`min-w-0 text-xs wrap-anywhere ${notice?.failed ? "text-destructive" : "text-muted-foreground"}`}
            >
              {notice?.text}
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

function ServiceLine({
  forward,
  ownNamespace,
  denied,
}: {
  forward: LocalForwardLine
  // The workload's namespace
  ownNamespace: string
  denied: string | null
}) {
  const label = `svc/${forward.name}:${forward.port}`
  const name =
    forward.namespace === ownNamespace
      ? label
      : `${label} in namespace ${forward.namespace}`
  return (
    <li
      tabIndex={-1}
      className="flex flex-wrap items-center gap-2 py-1.5 outline-none first:pt-0"
    >
      <div className="min-w-48 flex-1">
        <p className="font-mono wrap-anywhere">{label}</p>
        <p className="text-xs wrap-anywhere text-muted-foreground">
          {forward.namespace} · used by {forward.variables.join(", ")}
        </p>
      </div>
      {forward.localPort !== null ? (
        <span className="font-mono">127.0.0.1:{forward.localPort}</span>
      ) : (
        <>
          {forward.starting && (
            <Loading label="Starting…" className="text-xs" />
          )}
          <DisabledHint reason={denied}>
            <LeavingButton
              to="row"
              variant="outline"
              size="xs"
              aria-label={`Forward ${name}`}
              disabled={forward.starting || denied !== null}
              focusableWhenDisabled
              onClick={forward.onForward}
            >
              Forward
            </LeavingButton>
          </DisabledHint>
          <ForwardFailure
            error={forward.error}
            onUseFreePort={forward.onUseFreePort}
            label={name}
          />
        </>
      )}
    </li>
  )
}

function VariableLine({ variable }: { variable: LocalVariableLine }) {
  const { name, original, value, secretKey, onReveal, onListKeys } = variable
  const [whole, setWhole] = useState(false)
  const show = (text: string) =>
    text === "" ? "Empty" : whole ? text : shortened(text)
  const long = [original, value].some((it) => (it?.length ?? 0) > VALUE_LIMIT)
  return (
    <li
      tabIndex={-1}
      className="flex flex-col gap-0.5 py-1.5 outline-none first:pt-0"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 font-mono wrap-anywhere">{name}</span>
        {/* Placed before the button so that the rightmost button does not move */}
        {variable.reading && (
          <Loading
            label={onListKeys ? "Reading the key names…" : "Reading the value…"}
            className="text-xs"
          />
        )}
        {onReveal && (
          <LeavingButton
            to="row"
            variant="outline"
            size="xs"
            aria-label={`Reveal ${name}`}
            disabled={variable.reading}
            focusableWhenDisabled
            onClick={onReveal}
          >
            Reveal
          </LeavingButton>
        )}
        {onListKeys && (
          <LeavingButton
            to="heading"
            variant="outline"
            size="xs"
            aria-label={`List keys of Secret ${variable.unlisted}`}
            disabled={variable.reading}
            focusableWhenDisabled
            onClick={onListKeys}
          >
            List keys
          </LeavingButton>
        )}
      </div>
      {original !== null && (
        <p className="font-mono text-xs whitespace-pre-wrap wrap-anywhere text-muted-foreground">
          <span className="font-sans">In the cluster: </span>
          {show(original)}
        </p>
      )}
      {variable.changed && value !== null && (
        <p className="font-mono text-xs whitespace-pre-wrap wrap-anywhere">
          <span className="font-sans">Locally: </span>
          {show(value)}
        </p>
      )}
      {long && (
        <Button
          variant="ghost"
          size="xs"
          className="self-start"
          aria-expanded={whole}
          aria-label={`${whole ? "Show less" : "Show the whole value"} of ${name}`}
          onClick={() => setWhole(!whole)}
        >
          {whole ? "Show less" : "Show the whole value"}
        </Button>
      )}
      {value === null && (
        <p className="text-xs wrap-anywhere text-muted-foreground">
          {secretKey ? `Secret/${secretKey.name}, key ${secretKey.key}. ` : ""}
          {variable.reason}
        </p>
      )}
      {variable.waiting.length > 0 && (
        <p className="text-xs wrap-anywhere">
          No forward yet to {variable.waiting.join(", ")}
        </p>
      )}
      {variable.notes.map((note) => (
        <p key={note} className="text-xs wrap-anywhere text-muted-foreground">
          {note}
        </p>
      ))}
      {variable.error && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {variable.error}
        </p>
      )}
    </li>
  )
}
