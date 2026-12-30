import { useId } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { Loading } from "@/adapter/in/components/Loading"
import { Button } from "@/adapter/in/ui/button"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { plural } from "@/domain/plural"
import { RELAY_HOURS } from "@/domain/relay"

export interface RelayFields {
  host: string
  port: string
  localPort: string
  namespace: string
  image: string
  hours: number
}

// The content of Forward to a Host. Shows the whole Job to be created before starting.
export function RelayTool({
  fields,
  onChange,
  connection,
  problem,
  manifest,
  blocked,
  creating,
  error,
  onStart,
}: {
  fields: RelayFields
  onChange: (change: Partial<RelayFields>) => void
  // Name of the connection target
  connection: string
  // Why it cannot start with the written values. Empty if it can.
  problem: string
  // YAML of the Job to create. Empty while values are missing.
  manifest: string
  // Why it cannot start (Read-only and so on). null if it can.
  blocked: string | null
  creating: boolean
  // Why creation failed
  error: string
  onStart: () => void
}) {
  const id = useId()
  const field = (
    name: "host" | "port" | "localPort" | "namespace" | "image",
    label: string,
    placeholder?: string,
  ) => (
    <div className="space-y-1">
      <label htmlFor={`${id}-${name}`} className="font-medium">
        {label}
      </label>
      <Input
        id={`${id}-${name}`}
        value={fields[name]}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        inputMode={
          name === "port" || name === "localPort" ? "numeric" : undefined
        }
        onChange={(event) => onChange({ [name]: event.currentTarget.value })}
      />
    </div>
  )
  // While nothing is written, do not show the reason in red
  const untouched = fields.host === "" && fields.port === ""
  const reason = blocked ?? (creating ? "The Job is being created" : problem)
  return (
    <form
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 py-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault()
        if (!reason) onStart()
      }}
    >
      <p>
        {`Reach a host that ${connection} can connect to, such as a database, from this computer. A Job runs a small pod that passes TCP on to the host, and a local port is forwarded to that pod. Only this forward can use the pod's port.`}
      </p>
      <fieldset disabled={creating} className="grid grid-cols-2 gap-3">
        {field("host", "Host", "db.internal")}
        {field("port", "Port", "5432")}
        {field("localPort", "Local port", "Any free port")}
        {field("namespace", "Namespace")}
        {field("image", "Image")}
        <div className="space-y-1">
          <label htmlFor={`${id}-hours`} className="font-medium">
            Stops after
          </label>
          <NativeSelect
            id={`${id}-hours`}
            value={fields.hours}
            onChange={(event) =>
              onChange({ hours: Number(event.currentTarget.value) })
            }
          >
            {RELAY_HOURS.map((hours) => (
              <NativeSelectOption key={hours} value={hours}>
                {plural(hours, "hour")}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </fieldset>
      <p className="text-muted-foreground">
        The Job is deleted when you press Stop, disconnect, close the cluster
        tab, or make the tab read-only. If it can't be deleted, it stops after
        this time and is removed a minute later.
      </p>
      <p
        role="status"
        className={`empty:sr-only ${untouched ? "text-muted-foreground" : "text-destructive"}`}
      >
        {problem}
      </p>
      {manifest && (
        <section className="flex flex-col gap-1">
          <h3 className="font-medium">Job to create</h3>
          <pre className="rounded-md border px-3 py-2 font-mono text-xs whitespace-pre-wrap select-text wrap-anywhere">
            {manifest}
          </pre>
        </section>
      )}
      {error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <DisabledHint reason={reason || null}>
          <Button type="submit" disabled={reason !== ""} focusableWhenDisabled>
            Create the Job and forward
          </Button>
        </DisabledHint>
        {creating && <Loading label="Creating the Job…" />}
      </div>
    </form>
  )
}
