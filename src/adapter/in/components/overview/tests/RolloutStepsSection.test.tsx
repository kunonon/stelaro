import { cleanup, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { AnalysisRunsSection } from "@/adapter/in/components/overview/AnalysisRunsSection"
import { RolloutStepsSection } from "@/adapter/in/components/overview/RolloutStepsSection"
import { argoRolloutOf } from "@/domain/argo-rollout"

const NOON = new Date(2026, 11, 23, 12, 0, 0)
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOON)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const show = (duration: string, startTime: Date) => {
  const rollout = argoRolloutOf(
    {
      apiVersion: "argoproj.io/v1alpha1",
      kind: "Rollout",
      metadata: { name: "web", uid: "r1", generation: 1 },
      spec: {
        strategy: {
          canary: { steps: [{ setWeight: 20 }, { pause: { duration } }] },
        },
      },
      status: {
        observedGeneration: "1",
        currentStepIndex: 1,
        stableRS: "aaa",
        currentPodHash: "bbb",
        controllerPause: true,
        pauseConditions: [
          { reason: "CanaryPauseStep", startTime: startTime.toISOString() },
        ],
      },
    },
    null,
  )
  if (!rollout) throw new Error("is not judged to be a Rollout")
  return render(
    <RolloutStepsSection
      rollout={rollout}
      podsError="forbidden"
      namespace="shop"
      openRelated={() => null}
    />,
  )
}

it("shows the current step and when a timed pause ends, and does not write uncountable Pods as 0", () => {
  show("10m", new Date(NOON.getTime() - 60_000))
  expect(screen.getByText(/^Continues by itself at 12:09/)).toBeTruthy()
  const current = screen.getByText("Current step").closest("li")
  expect(current?.getAttribute("aria-current")).toBe("step")
  expect(current?.textContent).toContain("2. Pause 10m")
  expect(screen.queryByText("Stops here")).toBeNull()
  const table = screen.getByRole("table")
  expect(
    within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent),
      ),
  ).toEqual([
    ["Stable", "hash aaa", "—", "—"],
    ["Canary", "hash bbb", "—", "—"],
  ])
  expect(screen.getByText("Could not count pods: forbidden")).toBeTruthy()
})

it("writes that it is waiting to proceed once the pause time has passed", () => {
  show("30s", new Date(NOON.getTime() - 60_000))
  expect(
    screen.getByText(/^The pause ended at .*Waiting for the controller/),
  ).toBeTruthy()
})

it("lists AnalysisRun results, telling 0 apart from unreadable", () => {
  const props = {
    runs: [],
    namespace: "shop",
    truncated: false,
    loading: false,
    readAt: NOON.getTime(),
    error: "",
    openRelated: () => null,
  }
  const { rerender } = render(<AnalysisRunsSection {...props} />)
  expect(screen.getByText("No analysis runs")).toBeTruthy()
  rerender(<AnalysisRunsSection {...props} runs={null} error="forbidden" />)
  expect(screen.queryByText("No analysis runs")).toBeNull()
  expect(
    screen.getByText("Could not read analysis runs: forbidden"),
  ).toBeTruthy()
  rerender(
    <AnalysisRunsSection
      {...props}
      runs={[
        {
          name: "web-1",
          uid: "a",
          source: "Step 2",
          phase: "Failed",
          message: "assessed Failed",
          startedAt: "",
          metrics: ["success: Failed, 2 failed"],
        },
      ]}
    />,
  )
  for (const text of ["web-1", "Step 2", "Failed", "success: Failed, 2 failed"])
    expect(screen.getByText(text)).toBeTruthy()
  // Also shown in the heading (stays when closed)
  expect(screen.getByText("1 failed")).toBeTruthy()
})
