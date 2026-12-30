// Organizes the results of running the same command on several Pods in reading order.
import {
  NO_SHELL,
  type RunOutcome,
  type RunOutput,
  STILL_RUNNING,
  STOP_TEXT,
} from "@/domain/container-run"
import { plural } from "@/domain/plural"

// notRun means it was not started because of cancellation.
export type PodRun =
  | { state: "waiting" | "running" | "notRun" }
  | { state: "ended"; outcome: RunOutcome }

export interface PodResult {
  pod: string
  run: PodRun
}

export interface OutputGroup extends RunOutput {
  pods: string[]
  exitCode: number | null
}

export interface RunResults {
  // Finished ones. Pods with the same exit code and output are grouped, ordered by count.
  outputs: OutputGroup[]
  // Those given up on before finishing due to timeout or cancellation. Includes the output so far.
  stopped: ({ pod: string; text: string } & RunOutput)[]
  notStarted: { pod: string; text: string }[]
  notRun: string[]
  waiting: number
  running: number
}

export function runResults(results: readonly PodResult[]): RunResults {
  const groups = new Map<string, OutputGroup>()
  const found: RunResults = {
    outputs: [],
    stopped: [],
    notStarted: [],
    notRun: [],
    waiting: 0,
    running: 0,
  }
  for (const { pod, run } of results) {
    if (run.state === "notRun") found.notRun.push(pod)
    else if (run.state !== "ended") found[run.state] += 1
    else if (run.outcome.kind === "notStarted")
      found.notStarted.push({
        pod,
        text: run.outcome.noShell ? NO_SHELL : run.outcome.error,
      })
    else if (run.outcome.kind === "stopped") {
      const { reason, stopped, stdout, stderr, truncated } = run.outcome
      found.stopped.push({
        pod,
        text: stopped
          ? STOP_TEXT[reason]
          : `${STOP_TEXT[reason]} ${STILL_RUNNING}`,
        stdout,
        stderr,
        truncated,
      })
    } else {
      const { exitCode, stdout, stderr, truncated } = run.outcome
      const key = JSON.stringify([exitCode, stdout, stderr, truncated])
      const group = groups.get(key)
      if (group) group.pods.push(pod)
      else groups.set(key, { pods: [pod], exitCode, stdout, stderr, truncated })
    }
  }
  found.outputs = [...groups.values()].sort(
    (a, b) => b.pods.length - a.pods.length,
  )
  return found
}

// One sentence announcing that results have arrived.
export function runSummary(results: readonly PodResult[]): string {
  const { outputs, stopped, notStarted, notRun } = runResults(results)
  const count = (keep: (group: OutputGroup) => boolean) =>
    outputs.filter(keep).reduce((sum, { pods }) => sum + pods.length, 0)
  const parts = [
    [count(({ exitCode }) => exitCode === 0), "exited with 0"],
    [count(({ exitCode }) => exitCode !== 0), "exited with an error"],
    [stopped.length, "stopped before the end"],
    [notStarted.length, "could not start"],
    [notRun.length, "not run"],
  ] as const
  return `Finished: ${parts
    .filter(([pods]) => pods > 0)
    .map(([pods, text]) => `${plural(pods, "pod")} ${text}`)
    .join(", ")}.`
}
