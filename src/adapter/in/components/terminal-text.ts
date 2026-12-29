import { TEMPORARY_NAMES } from "@/adapter/in/components/temporary-pod-names"
import type { DockedTerminal } from "@/adapter/in/hooks/useTerminals"
import { errorMessage } from "@/domain/error-text"
import type { TemporaryPurpose } from "@/domain/temporary-pod"
import type { TerminalMode } from "@/port/cluster-api"

type State = Pick<
  DockedTerminal,
  | "status"
  | "container"
  | "connectedContainer"
  | "input"
  | "stdinOnce"
  | "message"
  | "error"
> & {
  // The connected Pod
  connectedPod: string
  mode: TerminalMode["kind"] | null
  // The purpose if connected to a Pod the app created; otherwise null
  temporary: TemporaryPurpose | null
  // The text about deleting the Pod, appended after it ends. Empty if none.
  endNote: string
}

const endedText = ({ error, endNote }: Pick<State, "error" | "endNote">) =>
  [error ? `Session ended: ${errorMessage(error)}` : "Session ended", endNote]
    .filter(Boolean)
    .join(". ")

// The status text of a Pod terminal
export function podTerminalText({
  status,
  mode,
  container,
  connectedPod,
  connectedContainer,
  input,
  stdinOnce,
  message,
  error,
  temporary,
  endNote,
}: State): string {
  switch (status) {
    case "idle":
      return "Shell runs a shell in the container. Attach connects to its main process. Debug adds a container with its own tools to the pod, or creates a copy of the pod."
    case "connecting":
      return message || `Connecting to ${container}…`
    case "open":
      if (mode === "debug")
        return `Debug container ${connectedContainer}, sharing processes with ${container}`
      if (mode === "attach") {
        if (!input)
          return `Attached to ${connectedContainer}. It does not read input, so only its output is shown`
        // For a stdinOnce container, Kubernetes closes standard input when the first attach ends
        return stdinOnce
          ? `Attached to ${connectedContainer}. Disconnecting closes its input (stdinOnce), which may end its main process`
          : `Attached to ${connectedContainer}`
      }
      return temporary === "run"
        ? `Attached to ${connectedContainer} of the temporary pod ${connectedPod}. If no prompt appears, press Enter. Disconnecting deletes the pod`
        : temporary
          ? `Shell in ${connectedContainer} of the ${TEMPORARY_NAMES[temporary].one} ${connectedPod}`
          : `Shell in ${connectedContainer}`
    case "ended":
      return endedText({ error, endNote })
  }
}

// The status text of a Node inspection terminal
export function nodeTerminalText({
  status,
  pod,
  message,
  error,
  endNote,
}: Pick<State, "status" | "message" | "error" | "endNote"> & {
  pod: string
}): string {
  switch (status) {
    case "idle":
      return ""
    case "connecting":
      return message || `Connecting to ${pod}…`
    case "open":
      return `Shell in the node shell pod ${pod}. The files of the node are in /host. The pod is deleted when you disconnect, exit the shell or make the tab read-only`
    case "ended":
      return endedText({ error, endNote })
  }
}

// The shell uses Tab and Escape, so the status line during terminal use tells the key to leave the
// terminal by keyboard alone
const LEAVE_HINT = "Press Ctrl+Shift+X to move focus out of the terminal."

// The terminal status line. While the terminal is in use (after connecting and after ending), adds
// the key to move out, and at the end any copy, paste or link failure (notice).
export const terminalStatusLine = (
  status: DockedTerminal["status"],
  text: string,
  notice: string,
  // Whether it ended without connecting. There is no terminal to leave, so the key to move out is
  // not added.
  refused = false,
): string =>
  [
    text,
    status === "open" || (status === "ended" && !refused) ? LEAVE_HINT : "",
    notice,
  ]
    .filter((part) => part !== "")
    .map((part, index, parts) =>
      // Add a final period only when more text follows (some status texts do not end with a period)
      index === parts.length - 1 || /[.!?…]$/.test(part) ? part : `${part}.`,
    )
    .join(" ")
