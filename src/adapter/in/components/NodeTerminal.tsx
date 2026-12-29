import { type ReactNode, useEffect, useId, useState } from "react"
import { Loading } from "@/adapter/in/components/Loading"
import { NoteLines } from "@/adapter/in/components/NoteLines"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import { SuggestedInput } from "@/adapter/in/components/SuggestedInput"
import {
  TerminalPanel,
  type TerminalPanelView,
} from "@/adapter/in/components/TerminalPanel"
import { nodeTerminalText } from "@/adapter/in/components/terminal-text"
import type { NodeShell } from "@/adapter/in/hooks/useNodeShell"
import type { TerminalStatus } from "@/adapter/in/hooks/useTerminals"
import { Button } from "@/adapter/in/ui/button"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { NODE_ACCESS, type NodeAccess } from "@/domain/node-shell"

const ACCESS: Record<NodeAccess, { label: string; text: string }> = {
  read: {
    label: "Read files",
    text: "Mounts the file system of the node at /host, read-only. The shell can still read every file on the node, including credentials. Mounts below /host can stay writable when the container runtime does not support recursive read-only mounts.",
  },
  general: {
    label: "General: processes and network of the node",
    text: "Mounts the file system of the node at /host with write access, and shares its processes, network and IPC. This is the default of kubectl debug node.",
  },
  privileged: {
    label: "Privileged: full access to the node",
    text: "Adds privileged mode to General. Use it to run chroot /host. The shell can change anything on the node.",
  },
}

export interface NodeTerminalProps {
  shell: NodeShell
  panel: TerminalPanelView
  status: TerminalStatus
  // Connected Pod.
  pod: string
  message: string
  // Why it ended.
  error: string
  // Sentence added after ending saying the Pod was deleted. Empty if none.
  endNote: string
  // Lines of Pods created to inspect this Node and not yet cleaned up.
  lines: ReactNode
  onOpenPod: (pod: { namespace: string; name: string }) => void
}

// Terminal for inspecting a Node. Shows the Pod content before creating it, and shows the terminal
// once connected.
export function NodeTerminal(props: NodeTerminalProps) {
  const { shell, panel, status, lines, onOpenPod } = props
  const id = useId()
  // Whether we went back to the screen for creating the next Pod after ending. Once started, the
  // terminal is shown again.
  const [composing, setComposing] = useState(false)
  const busy = status === "connecting" || status === "open"
  if (busy && composing) setComposing(false)
  // The pressed button is removed with the terminal, so move to the first field of the create
  // screen.
  useEffect(() => {
    if (composing) document.getElementById(`${id}-image`)?.focus()
  }, [composing, id])
  if (status !== "idle" && !composing)
    return (
      <TerminalPanel
        {...panel}
        status={status}
        text={nodeTerminalText(props)}
        idleFocusId={`${id}-again`}
        lines={lines}
        controls={
          !busy && (
            <Button
              id={`${id}-again`}
              variant="outline"
              size="sm"
              onClick={() => setComposing(true)}
            >
              New shell…
            </Button>
          )
        }
      />
    )

  const { others } = shell
  return (
    <div className="flex h-full min-h-0 flex-col">
      {lines}
      {others.reading && (
        <p className="border-b px-3 py-1 text-xs">
          <Loading label="Checking for shell pods left on this node…" />
        </p>
      )}
      {others.note && (
        <NoteLines
          notes={[{ id: "others", tone: "muted", text: others.note }]}
        />
      )}
      {others.pods.map((pod) => (
        <div
          key={`${pod.namespace}/${pod.name}`}
          className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-sm"
        >
          <p className="min-w-60 flex-1 wrap-anywhere">
            The pod {pod.name} in namespace {pod.namespace} on this node is
            labeled as a node shell pod, but this tab cannot confirm that this
            app created it.
          </p>
          <Button
            variant="outline"
            size="sm"
            aria-label={`Open the pod ${pod.name}`}
            onClick={() => onOpenPod(pod)}
          >
            Open the pod
          </Button>
        </div>
      ))}
      <form
        className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3 text-sm"
        onSubmit={(event) => {
          event.preventDefault()
          shell.onStart()
        }}
      >
        <div className="max-w-2xl space-y-4">
          <div className="space-y-1">
            <p className="font-medium wrap-anywhere">{shell.question}</p>
            <p>
              The pod runs on this node, even if the node is cordoned or has
              taints. It is deleted when you disconnect, exit the shell, make
              the tab read-only or close the cluster tab.
            </p>
            <p className="text-muted-foreground">
              If the app quits before the pod is deleted, or the connection is
              lost, the pod stops after 8 hours and stays in the cluster until
              it is deleted.
            </p>
          </div>
          <SuggestedInput
            id={`${id}-image`}
            label="Image"
            placeholder={shell.defaultImage}
            value={shell.image}
            suggestions={shell.images}
            onChange={shell.onImageChange}
          />
          <SuggestedInput
            id={`${id}-namespace`}
            label="Namespace"
            value={shell.namespace}
            suggestions={shell.namespaces}
            onChange={shell.onNamespaceChange}
          />
          <div className="space-y-1">
            <label htmlFor={`${id}-access`} className="font-medium">
              Access
            </label>
            <NativeSelect
              id={`${id}-access`}
              className="w-full"
              value={shell.access}
              aria-describedby={`${id}-access-hint`}
              onChange={(event) =>
                shell.onAccessChange(event.currentTarget.value as NodeAccess)
              }
            >
              {NODE_ACCESS.map((access) => (
                <NativeSelectOption key={access} value={access}>
                  {ACCESS[access].label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <p
              id={`${id}-access-hint`}
              className="text-xs text-muted-foreground"
            >
              {ACCESS[shell.access].text}
            </p>
          </div>
          <p
            role="status"
            className={`wrap-anywhere ${shell.notice.warning ? "text-warning" : "text-muted-foreground"}`}
          >
            {shell.notice.text}
          </p>
          <div>
            <h4 className="font-medium">Manifest of the pod</h4>
            <pre className="overflow-x-auto rounded-md border px-3 py-2 font-mono text-xs">
              {shell.yaml}
            </pre>
          </div>
          {shell.error && (
            <p role="alert" className="wrap-anywhere text-destructive">
              {shell.error}
            </p>
          )}
          {shell.accessNote && (
            <p className="wrap-anywhere text-muted-foreground">
              {shell.accessNote}
            </p>
          )}
          {shell.creating && (
            <p>
              <Loading label="Creating the pod…" />
            </p>
          )}
          <ReadOnlyHint
            readOnly={false}
            reason={shell.lock}
            blocked={shell.blocked}
          >
            <Button
              type="submit"
              size="sm"
              disabled={shell.lock !== null || shell.blocked !== null}
              focusableWhenDisabled
            >
              Create and connect
            </Button>
          </ReadOnlyHint>
        </div>
      </form>
    </div>
  )
}
