import { type ReactElement, useRef } from "react"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { useFocusPanelOnRemoval } from "@/adapter/in/components/overview/focus-panel"
import { TEMPORARY_NAMES } from "@/adapter/in/components/temporary-pod-names"
import type { TemporaryPodEntry } from "@/adapter/in/hooks/useTemporaryPods"
import { Button } from "@/adapter/in/ui/button"
import { errorText } from "@/domain/error-text"
import { endsPod } from "@/domain/temporary-pod"

function LineButton({
  label,
  pod,
  preposition = "",
  disabled = null,
  onSelect,
}: {
  label: string
  pod: string
  // The word placed between label and the Pod name in the accessible name
  preposition?: string
  // Why it cannot be pressed. null if it can.
  disabled?: string | null
  onSelect: () => void
}): ReactElement {
  const button = useRef<HTMLButtonElement>(null)
  // Pressing it can remove the whole row
  useFocusPanelOnRemoval(button)
  return (
    <DisabledHint reason={disabled}>
      <Button
        ref={button}
        variant="outline"
        size="sm"
        aria-label={[label, preposition, pod].filter(Boolean).join(" ")}
        disabled={disabled !== null}
        focusableWhenDisabled
        onClick={onSelect}
      >
        {label}
      </Button>
    </DisabledHint>
  )
}

function lineText(
  {
    name,
    namespace,
    purpose,
    state,
    held,
    earlier,
    undeletable,
  }: TemporaryPodEntry,
  connection: string,
  live: boolean,
): string {
  const pod = `the ${TEMPORARY_NAMES[purpose].one} ${name}`
  const Pod = `The ${TEMPORARY_NAMES[purpose].one} ${name}`
  const place = `in namespace ${namespace} on ${connection}`
  // If the automatic deletion on close is known to be rejected too, do not say it will be deleted
  const leaves = !held || undeletable === "denied"
  const unless = "unless you sign in and reconnect first"
  const after = leaves
    ? held
      ? "This app is not allowed to delete it, so it stays when you close the cluster tab."
      : "It stays when you close the cluster tab."
    : undeletable === "signIn"
      ? `It stays when you close the cluster tab, ${unless}.`
      : "It is deleted when you close the cluster tab."
  if (live)
    return `The terminal is connected to ${pod} ${place}. ${endsPod(purpose, "user") && undeletable === null ? "It is deleted when you disconnect." : after}`
  switch (state) {
    case "creating":
      return `Creating ${pod} ${place}…`
    case "deleting":
      return `Deleting ${pod} ${place}…`
    case "checking":
      return `Read-only was turned on, so ${pod} ${place} is being deleted…`
    case "unconfirmed":
      return `Could not confirm whether ${pod} was created ${place}. Look for it in Pods. This app does not delete it.`
    case "failed":
      return `${Pod} was not created ${place}.`
    case "unread":
      return `Could not check whether ${pod} from an earlier session is still ${place}.`
    case "undeleted":
      return `Could not confirm whether ${pod} ${place} was deleted. ${
        leaves
          ? "If it still exists, it stays when you close the cluster tab."
          : undeletable === "signIn"
            ? `If it still exists, it stays when you close the cluster tab, ${unless}.`
            : "If it still exists, it is deleted when you close the cluster tab."
      }`
    case "ready":
      return `${Pod}${earlier ? " from an earlier session" : ""} is still ${place}.${earlier && undeletable === null ? "" : ` ${after}`}${undeletable === null ? " Delete it now?" : ""}`
  }
}

// Rows for Pods that the app created and has not cleaned up yet. While a terminal is connected,
// only the name is shown and nothing is asked.
export function TemporaryPodLines({
  pods,
  connection,
  live,
  lockOf,
  onConnect,
  onKeep,
  onRemove,
}: {
  pods: readonly TemporaryPodEntry[]
  // Name of the connection target
  connection: string
  // Pods (namespace/name) whose terminal is connected or connecting
  live: readonly string[]
  // Why objects in that namespace cannot be changed. null if they can.
  lockOf: (namespace: string) => string | null
  // Reconnects. Not passed where connecting is impossible.
  onConnect?: (pod: TemporaryPodEntry) => void
  onKeep: (pod: TemporaryPodEntry) => void
  onRemove: (pod: TemporaryPodEntry) => void
}) {
  return pods.map((pod) => {
    const {
      name,
      namespace,
      purpose,
      state,
      held,
      error,
      denied,
      undeletable,
    } = pod
    const { short } = TEMPORARY_NAMES[purpose]
    // A row whose creation is not confirmed does not belong to a terminal connected to another Pod
    // with the same name
    const connected = pod.uid !== "" && live.includes(`${namespace}/${name}`)
    const locked = lockOf(namespace)
    return (
      <div
        key={pod.id}
        className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-sm"
      >
        <div className="min-w-60 flex-1 wrap-anywhere">
          <p role="status">{lineText(pod, connection, connected)}</p>
          {error && (
            <p role="alert" className="text-destructive">
              {state === "ready"
                ? `Could not delete ${name}: ${undeletable === "signIn" ? "Sign in and reconnect." : error}`
                : errorText(error)}
            </p>
          )}
        </div>
        {(state === "unconfirmed" || state === "failed") && (
          <LineButton label="Dismiss" pod={name} onSelect={() => onKeep(pod)} />
        )}
        {["ready", "undeleted", "unread"].includes(state) && !connected && (
          // When wrapping, send all three buttons to the next line together
          <div className="flex flex-wrap items-center gap-2">
            {onConnect && pod.container && state === "ready" && (
              <LineButton
                label={purpose === "run" ? "Attach" : "Open a shell"}
                preposition={purpose === "run" ? "to" : "in"}
                pod={name}
                disabled={locked}
                onSelect={() => onConnect(pod)}
              />
            )}
            <LineButton
              // For something that does not disappear on close, this only removes the row
              label={
                held && undeletable !== "denied"
                  ? `Keep the ${short}`
                  : "Dismiss"
              }
              pod={name}
              onSelect={() => onKeep(pod)}
            />
            <LineButton
              label={`Delete the ${short}`}
              pod={name}
              disabled={locked ?? denied}
              onSelect={() => onRemove(pod)}
            />
          </div>
        )}
      </div>
    )
  })
}
