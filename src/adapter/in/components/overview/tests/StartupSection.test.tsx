import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { StartupSection } from "@/adapter/in/components/overview/StartupSection"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import type { StartupStage } from "@/domain/pod-startup"

afterEach(cleanup)

function show(stages: StartupStage[]) {
  render(
    <SectionStateContext
      value={{ isOpen: () => true, setOpen: () => {}, keepOpen: () => {} }}
    >
      <StartupSection
        stages={stages}
        created={0}
        asOf={9000}
        summary="Summary"
        pulls={new Map()}
        refresh={undefined}
      />
    </SectionStateContext>,
  )
  return {
    took: screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => (row as HTMLTableRowElement).cells[2].textContent),
    bars: screen
      .queryAllByRole("img")
      .map((bar) => bar.getAttribute("aria-label")),
  }
}
const stage = (label: string, more: Partial<StartupStage>): StartupStage => ({
  label,
  container: "",
  from: null,
  to: null,
  state: "waiting",
  reason: "",
  ...more,
})

it("an unfinished stage also shows in text the duration up to the read time and that it has not finished", () => {
  const { took, bars } = show([
    stage("Scheduling", { from: 0, to: 1000, state: "done" }),
    stage("Init: migrate", { from: 2000, reason: "running" }),
    stage("Start: app", { reason: "PodInitializing" }),
  ])
  expect(took).toEqual(["1s", "7s so far", "—"])
  // No bar is drawn for a stage that has not started
  expect(bars).toEqual([
    "Scheduling: from 0s to 1s after the pod was created",
    "Init: migrate: from 2s after the pod was created, not finished yet",
  ])
})

it("an unknown stage is Unknown, and a stage with only an unknown start announces only its end", () => {
  const { took, bars } = show([
    stage("Start: proxy", { state: "unknown", reason: "it restarted" }),
    stage("Start: app", { to: 5000, state: "done" }),
  ])
  expect(took).toEqual(["Unknown", "—"])
  expect(bars).toEqual([
    "Start: proxy: unknown",
    "Start: app: finished 5s after the pod was created",
  ])
})
