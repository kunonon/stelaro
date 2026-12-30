import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { UsageGauge } from "@/adapter/in/components/UsageGauge"
import { type PodResources, rowUsage } from "@/domain/usage"

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const MI = 1024 * 1024
const usage = { namespace: "default", name: "web", cpu: 310, memory: 440 * MI }
const none: PodResources = {
  cpuRequest: null,
  cpuLimit: null,
  memoryRequest: null,
  memoryLimit: null,
}

// Hovers over the CPU cell and returns the tip content
function openTip(cpu: number, resources: PodResources | undefined) {
  render(
    <UsageGauge
      label="CPU"
      cell={rowUsage({ ...usage, cpu }, resources).cpu}
    />,
  )
  const trigger = screen.getByText(`${cpu}m`).parentElement as HTMLElement
  fireEvent.pointerEnter(trigger, { pointerType: "mouse" })
  fireEvent.mouseEnter(trigger)
  fireEvent.mouseMove(trigger)
  act(() => {
    vi.advanceTimersByTime(300)
  })
  return document.querySelector("[data-slot=tooltip-content]") as HTMLElement
}

const texts = (tip: HTMLElement) =>
  Array.from(tip.querySelectorAll("span, div"))
    .filter((element) => element.children.length === 0)
    .map((element) => element.textContent)
    .filter(Boolean)

it("hovering shows a large bar with the usage and leader-line labels for requests and limits", () => {
  const tip = openTip(310, { ...none, cpuRequest: 250, cpuLimit: 500 })

  expect(texts(tip)).toEqual([
    "CPU",
    "310m",
    "62% of limits · 124% of requests",
    "Usage 310m",
    "Requests 250m",
    "Limits 500m",
  ])
  // The fill is the ratio to limits, and the requests line is at the position of requests
  const fill = tip.querySelector<HTMLElement>("[data-slot=usage-chart-fill]")
  expect(fill?.style.width).toBe("62%")
  expect(
    tip.querySelector<HTMLElement>("[data-slot=usage-chart-request]")?.style
      .left,
  ).toBe("calc(50% - 0.5px)")
  // Only the label pushed to the edge (limits) gets an L-shaped leader line
  expect(tip.querySelectorAll("[data-slot=usage-chart-stub]")).toHaveLength(1)
  // The chart is not announced by screen readers (the aria-valuetext of the bar in the list conveys
  // the same values)
  expect(
    tip
      .querySelector("[aria-hidden=true]")
      ?.contains(tip.querySelector("[data-slot=usage-chart]")),
  ).toBe(true)
})

it("merges the labels into one and draws no requests line when requests equals limits", () => {
  const tip = openTip(505, { ...none, cpuRequest: 512, cpuLimit: 512 })

  expect(texts(tip)).toContain("Requests & Limits 512m")
  expect(texts(tip)).not.toContain("Limits 512m")
  expect(tip.querySelector("[data-slot=usage-chart-request]")).toBeNull()
})

it("draws a line from the right edge, as for limits, and writes No limits when there are no limits", () => {
  const tip = openTip(900, { ...none, cpuRequest: 250 })

  expect(texts(tip)).toEqual([
    "CPU",
    "900m",
    "360% of requests",
    "Usage 900m",
    "›",
    "Requests 250m",
    "No limits",
  ])
  // Both the usage at the right edge and No limits are bent into an L shape
  expect(tip.querySelectorAll("[data-slot=usage-chart-stub]")).toHaveLength(2)
})

it("shows only No requests / No limits in a dashed frame when there are neither requests nor limits", () => {
  const tip = openTip(12, none)

  expect(texts(tip)).toEqual(["CPU", "12m", "Usage", "No requests / No limits"])
  expect(tip.querySelector("[data-slot=usage-chart]")).toBeNull()
})

it("shows only the usage, without claiming absence, for a row whose requests and limits are unknown", () => {
  const tip = openTip(12, undefined)

  expect(texts(tip)).toEqual(["CPU", "12m", "Usage"])
})
