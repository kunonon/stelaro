import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AttemptsSection } from "@/adapter/in/components/overview/AttemptsSection"
import { QueueSection } from "@/adapter/in/components/overview/QueueSection"
import { RunsView } from "@/adapter/in/components/RunsView"
import { jobAttempts } from "@/domain/job-attempts"
import { kueueWorkloadOf } from "@/domain/kueue"
import { workloadPods } from "@/domain/workload-pods"

// Compare only the seconds part, so as not to depend on the local time zone
const NOW = Date.parse("2026-12-01T00:10:00Z")
beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const at = (second: number) =>
  `2026-12-01T00:00:${String(second).padStart(2, "0")}Z`
const ended = (name: string, exitCode: number, second: number) => ({
  name,
  state: { terminated: { exitCode, reason: "Error", finishedAt: at(second) } },
})
const job = {
  apiVersion: "batch/v1",
  kind: "Job",
  metadata: { uid: "j1", name: "load" },
  spec: { template: { spec: {} } },
}
const pod = (
  name: string,
  phase: string,
  containerStatuses: unknown[],
  startTime = at(0),
) => ({
  key: name,
  name,
  namespace: "shop",
  cells: [name, "0/1", phase, "0"],
  object: {
    metadata: {
      ownerReferences: [{ kind: "Job", uid: "j1", controller: true }],
    },
    status: { phase, startTime, containerStatuses },
  },
})
const attemptsOf = (rows: ReturnType<typeof pod>[], truncated = false) =>
  jobAttempts(
    job,
    workloadPods(
      job,
      { columns: ["Name", "Ready", "Status", "Restarts"], rows, truncated },
      null,
      { newest: null },
    ),
  )
const show = (over: Partial<ComponentProps<typeof AttemptsSection>>) =>
  render(
    <AttemptsSection
      attempts={null}
      error=""
      onRetry={() => {}}
      openRelated={() => null}
      onOpenLogs={() => {}}
      {...over}
    />,
  )
const rowTexts = () =>
  [...document.querySelectorAll("tbody tr")].map((row) => row.textContent)

describe("the Attempts section", () => {
  it("shows the failure time that determined the order, separate from the time of a sidecar that ended later", () => {
    show({
      attempts: attemptsOf([
        pod("second", "Failed", [ended("app", 1, 20)]),
        pod("first", "Failed", [ended("app", 1, 10), ended("proxy", 137, 50)]),
      ]),
    })
    const [first, second] = rowTexts()
    expect(first).toMatch(/^first.*\(app\) at \d\d:\d\d:10.*ended \d\d:\d\d:50/)
    expect(second).toMatch(/^second.*\(app\) at \d\d:\d\d:20/)
  })

  it("shows when the previous run failed even for a Pod that restarted and is running", () => {
    show({
      attempts: attemptsOf([
        pod("p", "Running", [
          {
            name: "app",
            state: { running: {} },
            lastState: ended("app", 1, 5).state,
          },
        ]),
      ]),
    })
    expect(rowTexts()[0]).toMatch(/\(app\) at \d\d:\d\d:05, previous run/)
  })

  it("does not leave a bare ago when the start time is ahead of the local clock", () => {
    show({
      attempts: attemptsOf([pod("p", "Running", [], "2026-12-01T00:10:05Z")]),
    })
    expect(rowTexts()[0]).not.toContain("ago")
  })

  it("adds + to the count of a cut-off list and keeps in the heading, even when closed, that it could not be read", () => {
    show({ attempts: attemptsOf([pod("p", "Running", [])], true), error: "x" })
    expect(screen.getByText("1+")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Attempts" }))
    expect(screen.getByText("Could not refresh")).toBeTruthy()
  })

  it("uses the singular when one row is not shown", () => {
    show({ attempts: { ...attemptsOf([]), dropped: 1 } })
    expect(screen.getByText("1 row is not shown.")).toBeTruthy()
  })
})

it("the Queue section shows the position without overlapping the field name", () => {
  render(
    <QueueSection
      workload={kueueWorkloadOf({
        key: "w",
        name: "w",
        namespace: "shop",
        cells: [],
        object: { spec: { queueName: "team-a" } },
      })}
      clusterQueue="cluster"
      position="3 in team-a"
      error=""
      loading={false}
      readAt={NOW}
    />,
  )
  expect(document.querySelector("dl")?.textContent).toBe(
    "LocalQueueteam-aClusterQueueclusterStatePendingPosition3 in team-a",
  )
})

it("Runs shows the read time and leaves no bare ago when the start time is ahead of the local clock", () => {
  render(
    <RunsView
      runs={[
        {
          key: "r",
          name: "report-1",
          startedAt: "2026-12-01T00:10:05Z",
          finishedAt: "",
          result: "Running",
          reason: "",
          lastExit: "—",
        },
      ]}
      notes={[]}
      retention=""
      error=""
      readAt={NOW}
      namespace="shop"
      openRelated={() => null}
    />,
  )
  expect(screen.getByText(/^Read at .*:10:00$/)).toBeTruthy()
  expect(rowTexts()[0]).not.toContain("ago")
})
