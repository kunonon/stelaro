import { expect, it } from "vitest"
import type { RunOutcome } from "@/domain/container-run"
import { type PodResult, runResults, runSummary } from "@/domain/run-results"

const ended = (pod: string, outcome: RunOutcome): PodResult => ({
  pod,
  run: { state: "ended", outcome },
})
const finished = (stdout: string, exitCode = 0): RunOutcome => ({
  kind: "finished",
  readAt: 1,
  exitCode,
  stdout,
  stderr: "",
  truncated: false,
})

it("groups Pods with the same output, separating timeouts, ones that could not start and ones never started", () => {
  const results = [
    ended("a", finished("v2")),
    ended("b", finished("v1")),
    ended("c", finished("v1")),
    ended("d", finished("v1", 1)),
    ended("e", {
      kind: "stopped",
      reason: "timedOut",
      stopped: false,
      stdout: "part",
      stderr: "",
      truncated: true,
    }),
    ended("f", {
      kind: "notStarted",
      code: 403,
      error: "forbidden",
      noShell: false,
    }),
    { pod: "g", run: { state: "notRun" } } as const,
  ]
  const found = runResults(results)
  expect(found.outputs.map(({ pods, exitCode }) => [pods, exitCode])).toEqual([
    [["b", "c"], 0],
    [["a"], 0],
    [["d"], 1],
  ])
  expect(found.stopped).toEqual([
    {
      pod: "e",
      text: "It did not finish within the time limit. The command may still be running in the container.",
      stdout: "part",
      stderr: "",
      // Output stopped partway also reports that it was cut off at the limit.
      truncated: true,
    },
  ])
  expect(found.notStarted).toEqual([{ pod: "f", text: "forbidden" }])
  expect(found.notRun).toEqual(["g"])
  expect(runSummary(results)).toBe(
    "Finished: 3 pods exited with 0, 1 pod exited with an error, 1 pod stopped before the end, 1 pod could not start, 1 pod not run.",
  )
})
