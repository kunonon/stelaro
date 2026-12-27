import { type RefObject, useId, useRef, useState } from "react"
import { CopyButton } from "@/adapter/in/components/CopyButton"
import { useCopyNotice } from "@/adapter/in/components/copy-notice"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { useFocusFallback } from "@/adapter/in/components/focus-fallback"
import { Loading } from "@/adapter/in/components/Loading"
import type { McpAttempt, RunningMcp } from "@/adapter/in/hooks/useMcpServers"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import {
  HIDDEN_TOKEN,
  type McpShared,
  mcpConfig,
  sharedText,
} from "@/domain/mcp"

// The screen for starting the MCP server. Makes the user read what is handed over, what is masked
// and what cannot be masked, and starts after consent.
// While running, shows the connection values and Stop.
export function McpServerTool({
  server,
  attempt,
  context,
  onStart,
  onStop,
  onCopy,
}: {
  // The one running for this connection. null if none.
  server: RunningMcp | null
  attempt: McpAttempt
  // The context name of the connection target
  context: string
  onStart: (shared: McpShared) => void
  onStop: (server: RunningMcp) => void
  onCopy: (text: string) => Promise<void>
}) {
  // Start disappears on starting and Stop on stopping. Move focus to the status row, which remains
  // either way.
  const status = useRef<HTMLParagraphElement>(null)
  const start = useRef<HTMLDivElement>(null)
  const stop = useRef<HTMLDivElement>(null)
  useFocusFallback(start, server === null, status)
  useFocusFallback(stop, server !== null, status)
  const error = attempt.error && (
    <p role="alert" className="wrap-anywhere text-destructive">
      {server ? "Could not stop the server: " : "Could not start the server: "}
      {attempt.error}
    </p>
  )
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4 text-sm">
      <div className="flex max-w-2xl flex-col items-start gap-4">
        <p
          ref={status}
          tabIndex={-1}
          role="status"
          className="font-medium wrap-anywhere outline-none"
        >
          {server
            ? `The MCP server for ${context} is running.`
            : `The MCP server for ${context} is not running.`}
        </p>
        {server ? (
          <>
            <Running server={server} context={context} onCopy={onCopy} />
            <div ref={stop} className="flex items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                disabled={attempt.doing !== null}
                focusableWhenDisabled
                onClick={() => onStop(server)}
              >
                Stop
              </Button>
              {attempt.doing === "stop" && (
                <Loading label="Stopping the server…" />
              )}
            </div>
          </>
        ) : (
          <StartForm
            starting={attempt.doing === "start"}
            startRef={start}
            onStart={onStart}
          />
        )}
        {error}
      </div>
    </div>
  )
}

function StartForm({
  starting,
  startRef,
  onStart,
}: {
  starting: boolean
  startRef: RefObject<HTMLDivElement | null>
  onStart: (shared: McpShared) => void
}) {
  const [shared, setShared] = useState<McpShared>({
    logs: false,
    values: false,
  })
  const [agreed, setAgreed] = useState(false)
  const blocked = agreed ? null : "Select the box above first."
  return (
    <form
      className="flex w-full flex-col items-start gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (agreed && !starting) onStart(shared)
      }}
    >
      <p>
        An AI tool on this computer can read this cluster through stelaro, with
        your permissions. It does not get your kubeconfig or credentials, it
        cannot change the cluster, and it cannot see your other tabs.
      </p>
      <fieldset disabled={starting} className="w-full space-y-2">
        <legend className="mb-2 font-medium">What the tool can read</legend>
        <p className="text-muted-foreground">
          Lists, resources, and events are always included.
        </p>
        <Choice
          label="Pod logs"
          note="When this is off, the last message of a stopped container is hidden too, because it can hold log lines."
          checked={shared.logs}
          onChange={(logs) => setShared({ ...shared, logs })}
        />
        <Choice
          label="ConfigMap and environment variable values"
          note="When this is off, the tool sees only their names. Values written inside other text, such as a YAML document in a custom resource, can still get through."
          checked={shared.values}
          onChange={(values) => setShared({ ...shared, values })}
        />
      </fieldset>
      <section className="space-y-2">
        <h3 className="font-medium">What stelaro hides</h3>
        <ul className="list-disc space-y-1 pl-5">
          <li>All Secret values</li>
          <li>Annotations that hold a copy of the applied manifest</li>
          <li>Values whose name or format looks like a credential</li>
        </ul>
        <p className="text-warning">
          Other credentials can still get through, for example in command
          arguments, annotations, custom resources, event messages, and anything
          you select above. The AI tool may send what it reads to another
          company.
        </p>
      </section>
      <Choice
        label="I understand that the tool may see credentials that stelaro cannot recognize"
        checked={agreed}
        onChange={setAgreed}
      />
      <div ref={startRef} className="flex items-center gap-3">
        <DisabledHint reason={blocked}>
          <Button
            type="submit"
            size="sm"
            disabled={blocked !== null || starting}
            focusableWhenDisabled
          >
            Start
          </Button>
        </DisabledHint>
        {starting && <Loading label="Starting the server…" />}
      </div>
      <p className="text-muted-foreground">
        The server accepts connections only from this computer. It stops when
        you stop it, close this tab, or quit stelaro.
      </p>
    </form>
  )
}

function Choice({
  label,
  note,
  checked,
  onChange,
}: {
  label: string
  note?: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  const id = useId()
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        className="mt-0.5 shrink-0"
        checked={checked}
        aria-describedby={note ? `${id}-note` : undefined}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <div className="min-w-0">
        <label htmlFor={id}>{label}</label>
        {note && (
          <p id={`${id}-note`} className="text-muted-foreground">
            {note}
          </p>
        )}
      </div>
    </div>
  )
}

function Running({
  server,
  context,
  onCopy,
}: {
  server: RunningMcp
  context: string
  onCopy: (text: string) => Promise<void>
}) {
  const { notice, write } = useCopyNotice(onCopy)
  return (
    <>
      <dl className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
        <dt className="text-muted-foreground">URL</dt>
        <dd className="wrap-anywhere">
          {server.url}
          <CopyButton label="Copy URL" text={server.url} onCopy={onCopy} />
        </dd>
        <dt className="text-muted-foreground">Token</dt>
        <dd>
          Hidden
          <CopyButton label="Copy token" text={server.token} onCopy={onCopy} />
        </dd>
        <dt className="text-muted-foreground">Shared</dt>
        <dd>{sharedText(server.shared)}</dd>
      </dl>
      <section className="w-full space-y-2">
        <h3 className="font-medium">Configuration for the AI tool</h3>
        <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
          {mcpConfig({ url: server.url, token: HIDDEN_TOKEN }, context)}
        </pre>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => write(mcpConfig(server, context), "Copied")}
          >
            Copy configuration with token
          </Button>
          <span
            role="status"
            className={
              notice?.failed ? "wrap-anywhere text-destructive" : undefined
            }
          >
            {notice?.text}
          </span>
        </div>
        <p className="text-muted-foreground">
          Anyone on this computer who has the token can read this cluster until
          the server stops. Each start makes a new URL and token.
        </p>
        <p className="text-warning">
          After you stop the server, remove this configuration from the AI tool.
          Another program could take over the port and answer in its place.
        </p>
      </section>
      <p>
        Everything the tool reads from the cluster appears in the Operation Log
        as “MCP read”.
      </p>
    </>
  )
}
