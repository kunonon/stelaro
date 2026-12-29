import { type ReactNode, useId, useState } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { dayTime } from "@/adapter/in/components/date-time"
import { ForwardFailure } from "@/adapter/in/components/forwards/ForwardFailure"
import { SavedForwards } from "@/adapter/in/components/forwards/SavedForwards"
import { Loading } from "@/adapter/in/components/Loading"
import { PortForwardList } from "@/adapter/in/components/PortForwardList"
import type { MeasuresValue } from "@/adapter/in/hooks/useMeasures"
import type { ForwardAttempt } from "@/adapter/in/hooks/usePortForwards"
import type { SavedForwardsView } from "@/adapter/in/hooks/useSavedForwards"
import { Button } from "@/adapter/in/ui/button"
import { PortForwardIcon } from "@/adapter/in/ui/icons"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { withLead } from "@/domain/container-run"
import { portLines } from "@/domain/listening-ports"
import type { DeclaredPort } from "@/domain/overview"
import {
  defaultLocalPort,
  type PortForward,
  parsePort,
} from "@/domain/port-forward"

export interface PodPortsProps {
  // Kind of the target (Pod, Service, Deployment, and so on).
  kind: string
  // TCP ports declared by the target. For a Service, the Service ports.
  ports: DeclaredPort[]
  // Ports declared but not forwardable (53/UDP).
  skipped: string[]
  // Running forwards to this target.
  forwards: PortForward[]
  // Saved forwards to this target.
  saved: SavedForwardsView
  // State per row of the start action.
  attemptOf: (row: string) => ForwardAttempt
  // Failures of stop and open, and why the list cannot be read.
  error: string
  // That forwarding is impossible because of how the target is built. null if possible.
  blocked: string | null
  // Reason when permission is known to be missing. null if none.
  denied?: string | null
  // Note about permission that may prevent connecting. Empty if none.
  accessNote?: string
  // Listening ports checked inside the container. checkAction is the button to check or cancel.
  check?: MeasuresValue["ports"] | null
  checkAction?: ReactNode
  // If localPort is null, a free number is chosen.
  onForward: (row: string, port: number, localPort: number | null) => void
  hostOf: (forward: PortForward) => string | null
  onOpen: (url: string) => void
  onStop: (forward: PortForward) => void
  isSaved: (forward: PortForward) => boolean
  onSave: (forward: PortForward) => void
}

// Key identifying the state of the field for starting by typing a number.
const TYPED = "typed"

// Port forwarding for Pods, Services, and workloads. Connects a declared port, or a typed port
// number, to 127.0.0.1 on this computer. It does not change Kubernetes objects, so it is usable
// while readonly. It is a path for writing into the Pod, so a note is shown on screen.
export function PodPorts({
  kind,
  ports,
  skipped,
  forwards,
  saved,
  attemptOf,
  error,
  blocked,
  denied: refused = null,
  accessNote = "",
  check = null,
  checkAction,
  onForward,
  ...listed
}: PodPortsProps) {
  const isPod = kind === "Pod"
  // What is chosen for a workload is the Pod-side number.
  const portLabel = kind === "Service" ? "Service port" : "Pod port"
  const denied = blocked ?? refused
  const typed = attemptOf(TYPED)
  const remoteId = useId()
  const localId = useId()
  const remoteHintId = useId()
  const localHintId = useId()
  const readFromId = useId()
  const [remote, setRemote] = useState("")
  const [local, setLocal] = useState("")
  const remotePort = parsePort(remote)
  // If empty, a free number is chosen. If filled in, do not start unless it is a valid number.
  const localPort = local.trim() === "" ? null : parsePort(local)
  const valid =
    remotePort !== null && (local.trim() === "" || localPort !== null)
  // Invalid input that is neither half-typed nor empty is shown below the field as the reason it
  // cannot be pressed.
  const remoteInvalid = remote.trim() !== "" && remotePort === null
  const localInvalid = local.trim() !== "" && localPort === null
  const found = check?.value ?? null
  const lines = portLines(ports, found?.read ?? null)

  return (
    <div className="flex flex-col gap-4 p-4 text-sm">
      <p className="text-muted-foreground">
        Forward a port of this {isPod ? "pod" : kind} to 127.0.0.1 on this
        computer. Forwards keep running until you stop them or close the cluster
        tab. Port forwarding stays available in read-only mode, so programs on
        this computer can write to the pod through a forwarded port.
      </p>
      {!isPod && (
        <p className="text-muted-foreground">
          All connections go to one ready pod. When that pod is gone or not
          ready, the next connection uses another one.
        </p>
      )}
      {blocked && <p>{blocked}</p>}
      {accessNote && <p className="text-muted-foreground">{accessNote}</p>}
      {error && (
        <p role="alert" className="break-words text-destructive">
          {error}
        </p>
      )}
      <section className="flex flex-col gap-2">
        <h3 className="font-medium">
          {found?.read.read ? "Declared and open ports" : "Declared ports"}
        </h3>
        {ports.length === 0 && (
          <p className="text-muted-foreground">
            {kind === "Service"
              ? "This Service has no TCP ports."
              : "The containers declare no TCP ports."}
          </p>
        )}
        {lines.length > 0 && (
          <ul className="flex flex-col gap-1">
            {lines.map((port) => {
              const attempt = attemptOf(port.key)
              return (
                <li
                  key={port.key}
                  tabIndex={-1}
                  className="flex flex-wrap items-center gap-2 outline-none"
                >
                  <span className="w-[5ch] shrink-0 font-mono">
                    {port.port}
                  </span>
                  <span className="min-w-0 flex-1 wrap-anywhere text-muted-foreground">
                    {port.detail}
                  </span>
                  {port.state && (
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      {port.state}
                    </span>
                  )}
                  {/* Put it before the button so that the rightmost button does not move. */}
                  {attempt.starting && (
                    <Loading label="Starting…" className="text-xs" />
                  )}
                  <DisabledHint reason={denied}>
                    <Button
                      variant="outline"
                      size="xs"
                      aria-label={`Forward port ${port.port}`}
                      disabled={attempt.starting || denied !== null}
                      focusableWhenDisabled
                      onClick={() =>
                        onForward(
                          port.key,
                          port.port,
                          defaultLocalPort(port.port),
                        )
                      }
                    >
                      <PortForwardIcon />
                      Forward
                    </Button>
                  </DisabledHint>
                  <ForwardFailure
                    {...attempt}
                    label={`${portLabel} ${port.port}`}
                  />
                </li>
              )
            })}
          </ul>
        )}
        {skipped.length > 0 && (
          <p className="text-muted-foreground">
            Only TCP ports can be forwarded. Not listed: {skipped.join(", ")}
          </p>
        )}
        {check && (
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              {checkAction}
              {check.containers.length > 1 && (
                <>
                  <label htmlFor={readFromId} className="text-muted-foreground">
                    Read from
                  </label>
                  <NativeSelect
                    id={readFromId}
                    size="sm"
                    value={check.container}
                    disabled={check.busy !== ""}
                    onChange={(event) =>
                      check.onContainerChange(event.target.value)
                    }
                  >
                    {check.containers.map((name) => (
                      <NativeSelectOption key={name} value={name}>
                        {name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </>
              )}
            </div>
            <PortCheck check={check} />
          </div>
        )}
      </section>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (valid && remotePort !== null && denied === null)
            onForward(TYPED, remotePort, localPort)
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={remoteId} className="text-muted-foreground">
            {portLabel}
          </label>
          <Input
            id={remoteId}
            inputMode="numeric"
            className="h-7 w-28"
            aria-invalid={remoteInvalid || undefined}
            aria-describedby={remoteInvalid ? remoteHintId : undefined}
            value={remote}
            onChange={(event) => setRemote(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={localId} className="text-muted-foreground">
            Local port
          </label>
          <Input
            id={localId}
            inputMode="numeric"
            placeholder="Random"
            className="h-7 w-28"
            aria-invalid={localInvalid || undefined}
            aria-describedby={localInvalid ? localHintId : undefined}
            value={local}
            onChange={(event) => setLocal(event.target.value)}
          />
        </div>
        <DisabledHint reason={denied}>
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={!valid || typed.starting || denied !== null}
            focusableWhenDisabled={typed.starting || denied !== null}
          >
            <PortForwardIcon />
            Forward
          </Button>
        </DisabledHint>
        {typed.starting && (
          <Loading label="Starting…" className="h-7 text-xs" />
        )}
        {remoteInvalid && (
          <p id={remoteHintId} className="basis-full text-xs text-destructive">
            {portLabel} must be a number from 1 to 65535
          </p>
        )}
        {localInvalid && (
          <p id={localHintId} className="basis-full text-xs text-destructive">
            Local port must be a number from 1 to 65535
          </p>
        )}
        <ForwardFailure
          {...typed}
          label={`the typed ${portLabel} ${typed.failedPort}`}
        />
      </form>
      <SavedForwards {...saved} denied={denied} />
      <section className="flex flex-col gap-2">
        <h3 className="font-medium">Active forwards</h3>
        {forwards.length === 0 ? (
          <p className="text-muted-foreground">
            No port forwards to this {isPod ? "pod" : kind}
          </p>
        ) : (
          <PortForwardList forwards={forwards} {...listed} />
        )}
      </section>
    </div>
  )
}

// The part of the check result that does not fit in rows. Which container has it open cannot be
// told from the files read.
function PortCheck({ check }: { check: MeasuresValue["ports"] }) {
  const { busy, value, hostNetwork } = check
  return (
    <div className="flex flex-col gap-1 text-muted-foreground wrap-anywhere">
      <p role="status" className="empty:-mb-1">
        {busy ? (
          <Loading
            label={
              busy === "running"
                ? "Checking listening ports…"
                : "Stopping the check…"
            }
          />
        ) : (
          value &&
          (value.read.gap
            ? withLead(
                value.read.read
                  ? "Can't check every port"
                  : "Can't check ports",
                value.read.gap,
              )
            : `Read from ${value.container} at ${dayTime(value.at, Date.now())}.${value.read.listeners.length === 0 ? " No TCP port is open." : ""}`)
        )}
      </p>
      {value?.read.elsewhere && !busy && (
        <p>
          All containers of a pod share its ports, so another container works
          too. If none has a shell, add a debug container from the Terminal tab,
          then choose it here.
        </p>
      )}
      {value && value.read.listeners.length > 0 && (
        <p>
          These are the open TCP ports of the whole pod. Which container opened
          a port is not shown.
          {hostNetwork &&
            " This pod uses the host network, so ports of the node are included."}
          {value.read.listeners.some(({ addresses }) =>
            addresses.includes("all interfaces (IPv6)"),
          ) &&
            " An IPv6 listener on all interfaces usually accepts IPv4 too, but this check can't tell."}
        </p>
      )}
    </div>
  )
}
