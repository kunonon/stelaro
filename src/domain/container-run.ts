// The request and result of a command run once inside a container. Same shape as Rust's run.rs.

// Read-only commands decided by the app.
export type Probe =
  | { kind: "listeningPorts" }
  | { kind: "diskUsage"; paths: string[] }
  | { kind: "cpuThrottling" }

// The reason it was stopped. lost means the connection dropped before the outcome arrived.
export type StopCause =
  | "cancelled"
  | "timedOut"
  | "readOnly"
  | "disconnected"
  | "lost"

export interface RunOutput {
  stdout: string
  stderr: string
  // Whether output beyond the limit was discarded.
  truncated: boolean
}

export type RunOutcome =
  // Finished. exitCode is null if it cannot be read.
  | ({ kind: "finished"; readAt: number; exitCode: number | null } & RunOutput)
  // Could not start. noShell means the container has no sh.
  | {
      kind: "notStarted"
      code: number | null
      error: string
      noShell: boolean
    }
  // Stopped waiting. stopped is whether it was confirmed to have stopped inside the container too.
  | ({ kind: "stopped"; reason: StopCause; stopped: boolean } & RunOutput)

export const STOP_TEXT: Record<StopCause, string> = {
  cancelled: "Cancelled.",
  timedOut: "It did not finish within the time limit.",
  readOnly: "Stopped because this tab became read-only.",
  disconnected: "Stopped because the cluster was disconnected.",
  lost: "The connection closed before the command reported its result.",
}

export const STILL_RUNNING =
  "The command may still be running in the container."

export const NO_SHELL = "This container has no shell (sh)."

// Adds what could not be done to the reason measurement failed. A cancel by the user is not written
// as a failure.
export const withLead = (lead: string, problem: string) =>
  problem.startsWith(STOP_TEXT.cancelled) ? problem : `${lead}: ${problem}`

// Text returned by a failed df and the like. If long, it makes other results unreadable.
const firstLine = (text: string) => text.trim().split("\n")[0]

// The reason it could not be measured. Empty if it finished with usable output. tool is the command
// known to be missing when the exit code is 127.
export function measureProblem(outcome: RunOutcome, tool: string): string {
  if (outcome.kind === "notStarted")
    return outcome.noShell ? NO_SHELL : outcome.error
  if (outcome.kind === "stopped")
    return outcome.stopped
      ? STOP_TEXT[outcome.reason]
      : `${STOP_TEXT[outcome.reason]} ${STILL_RUNNING}`
  const { exitCode, stderr } = outcome
  if (exitCode === 0) return ""
  if (exitCode === 126 || exitCode === 127)
    return `This container has no ${tool}.`
  return (
    firstLine(stderr) ||
    (exitCode === null
      ? "The command ended without an exit code."
      : `The command ended with exit code ${exitCode}.`)
  )
}
