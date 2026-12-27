import { type ReactNode, use, useId } from "react"
import {
  containerLabel,
  missingDefaultNote,
} from "@/adapter/in/components/container-label"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { NoteLines } from "@/adapter/in/components/NoteLines"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import {
  TerminalPanel,
  type TerminalPanelView,
} from "@/adapter/in/components/TerminalPanel"
import { podTerminalText } from "@/adapter/in/components/terminal-text"
import type { TerminalStatus } from "@/adapter/in/hooks/useTerminals"
import { Button } from "@/adapter/in/ui/button"
import {
  AttachIcon,
  DebugIcon,
  LockIcon,
  ShellIcon,
} from "@/adapter/in/ui/icons"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import type { PodContainer } from "@/domain/overview"
import type { TemporaryPurpose } from "@/domain/temporary-pod"
import type { TerminalMode } from "@/port/cluster-api"

export type TerminalKind = TerminalMode["kind"]

export interface PodTerminalProps {
  containers: PodContainer[]
  // Container chosen in the selector.
  container: string
  // Default container named by the annotation. (default) is added in the selector.
  defaultContainer?: string
  // Whether the default container is not among the options and the first one is selected instead.
  defaultMissing?: boolean
  onContainerChange: (name: string) => void
  status: TerminalStatus
  mode: TerminalKind | null
  // Connected Pod and container (the added container for Debug).
  connectedPod: string
  connectedContainer: string
  input: boolean
  // Whether closing also closes the container's standard input.
  stdinOnce: boolean
  message: string
  error: string
  readOnly: boolean
  // Reasons for operations known to lack permission. null if none.
  denied?: Record<(typeof KINDS)[number]["kind"], string | null>
  // Note about permission that may prevent connecting. Empty if none.
  accessNote?: string
  // The terminal itself. Same shape as the Node terminal.
  panel: TerminalPanelView
  // Purpose if connected to a Pod created by the app. null otherwise.
  temporary: TemporaryPurpose | null
  // Sentence added after ending saying the Pod was deleted. Empty if none.
  endNote: string
  onOpen: (kind: "shell" | "attach") => void
  // Opens the Debug work screen.
  onDebug: () => void
  // Line for copies made from this Pod, or saying this Pod was created by the app. Nothing is
  // rendered if none.
  copies: ReactNode
}

const KINDS = [
  { kind: "shell", label: "Shell", Icon: ShellIcon },
  { kind: "attach", label: "Attach", Icon: AttachIcon },
  { kind: "debug", label: "Debug…", Icon: DebugIcon },
] as const

const ALLOWED = { shell: null, attach: null, debug: null }

const EPHEMERAL_DEBUG_REASON =
  "Debug cannot target an ephemeral container. Select a regular container."
const SIDECAR_DEBUG_REASON =
  "Debug cannot target a sidecar. Select a regular container."

// Terminal inside a Pod. Choose a container and connect by Shell, Attach, or Debug.
export function PodTerminal(props: PodTerminalProps) {
  const {
    containers,
    container,
    defaultContainer = "",
    defaultMissing = false,
    onContainerChange,
    status,
    readOnly,
    denied = ALLOWED,
    accessNote = "",
    panel,
    onOpen,
    onDebug,
    copies,
  } = props
  const containerId = useId()
  const debugReasonId = useId()
  const lockReason = use(LockReasonContext)
  const busy = status === "connecting" || status === "open"
  const selected = containers.find((entry) => entry.name === container)
  // Ephemeral containers and sidecars cannot be chosen as the Debug target (targetContainerName).
  // The reason varies with the chosen type.
  const debugUnavailableReason = selected?.ephemeral
    ? EPHEMERAL_DEBUG_REASON
    : selected?.sidecar
      ? SIDECAR_DEBUG_REASON
      : null

  return (
    <TerminalPanel
      {...panel}
      status={status}
      text={podTerminalText(props)}
      idleFocusId={containerId}
      lines={copies}
      controls={
        <>
          <div className="flex max-w-full items-center gap-2">
            <label
              htmlFor={containerId}
              className="text-sm text-muted-foreground"
            >
              Container
            </label>
            <NativeSelect
              id={containerId}
              size="sm"
              className="min-w-0"
              value={container}
              disabled={busy}
              onChange={(event) => onContainerChange(event.currentTarget.value)}
            >
              {containers.map((entry) => (
                <NativeSelectOption key={entry.name} value={entry.name}>
                  {containerLabel(entry.name, {
                    ...entry,
                    isDefault: entry.name === defaultContainer,
                  })}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          {(busy ? [] : KINDS).map(({ kind, label, Icon }) => {
            // The reason Debug cannot be pressed when an ephemeral container or sidecar is chosen
            // is shown in a Tooltip that also opens on focus. Tooltips are not conveyed to
            // assistive technology, so also link the same text with aria-describedby. DisabledHint
            // shows the readonly and permission reasons.
            const unavailable =
              kind === "debug" && debugUnavailableReason !== null && !readOnly
            const refused = readOnly || unavailable ? null : denied[kind]
            const button = (
              <Button
                key={kind}
                variant="outline"
                size="sm"
                disabled={
                  readOnly ||
                  !selected ||
                  refused !== null ||
                  (kind === "debug" && debugUnavailableReason !== null)
                }
                focusableWhenDisabled={
                  readOnly || unavailable || refused !== null
                }
                // Passing undefined would even erase the description that DisabledHint links.
                {...(unavailable && { "aria-describedby": debugReasonId })}
                onClick={() => (kind === "debug" ? onDebug() : onOpen(kind))}
              >
                {readOnly ? <LockIcon /> : <Icon />}
                {label}
              </Button>
            )
            return unavailable ? (
              <Tooltip key={kind} content={debugUnavailableReason}>
                {button}
              </Tooltip>
            ) : (
              <DisabledHint
                key={kind}
                reason={readOnly ? lockReason : refused}
                icon={readOnly && <LockIcon className="size-3" />}
              >
                {button}
              </DisabledHint>
            )
          })}
          {debugUnavailableReason && !readOnly && !busy && (
            <span id={debugReasonId} className="sr-only">
              {debugUnavailableReason}
            </span>
          )}
        </>
      }
      notes={
        <>
          {accessNote && (
            <NoteLines
              notes={[{ id: "access", tone: "muted", text: accessNote }]}
            />
          )}
          {defaultMissing && (
            <NoteLines
              notes={[
                {
                  id: "default",
                  tone: "muted",
                  text: missingDefaultNote(defaultContainer, container),
                },
              ]}
            />
          )}
        </>
      }
    />
  )
}
