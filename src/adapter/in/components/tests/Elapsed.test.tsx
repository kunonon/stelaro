import { act, cleanup, render } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Elapsed } from "@/adapter/in/components/Elapsed"

beforeEach(() => {
  vi.stubEnv("TZ", "Asia/Tokyo")
  vi.useFakeTimers({ now: new Date("2026-12-22T05:20:00Z") })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

// Text of the rendered lines.
const lines = (container: HTMLElement) =>
  [...(container.firstElementChild?.children ?? [])].map(
    (line) => line.textContent,
  )

it("shows the elapsed time and running duration on the first line and the local time zone time on the second", () => {
  const { container, rerender } = render(<Elapsed at="2026-12-22T05:08:00Z" />)
  expect(lines(container)).toEqual(["12m ago", "2026-12-22 14:08:00"])
  rerender(<Elapsed at="2026-12-22T05:08:00Z" verb="finished" ran="4h" />)
  expect(lines(container)).toEqual([
    "finished 12m ago, ran for 4h",
    "2026-12-22 14:08:00",
  ])
})

it("shows only the time on one line when clock skew would make the elapsed time negative by 2 seconds or more", () => {
  const { container, rerender } = render(
    <Elapsed at="2026-12-22T05:20:01Z" verb="started" />,
  )
  expect(lines(container)).toEqual(["started 0s ago", "2026-12-22 14:20:01"])
  rerender(<Elapsed at="2026-12-22T05:20:02Z" verb="started" />)
  expect(lines(container)).toEqual(["started 2026-12-22 14:20:02"])
})

it("shows an unreadable date as its text, and nothing when there is no time", () => {
  const { container, rerender } = render(<Elapsed at="soon" verb="started" />)
  expect(lines(container)).toEqual(["started soon"])
  rerender(<Elapsed at="" verb="started" />)
  expect(container.innerHTML).toBe("")
})

it("recomputes the elapsed time every 10 seconds without making it an announcement target", () => {
  const { container } = render(<Elapsed at="2026-12-22T05:19:55Z" />)
  expect(lines(container)[0]).toBe("5s ago")
  act(() => vi.advanceTimersByTime(10_000))
  expect(lines(container)[0]).toBe("15s ago")
  expect(container.querySelector("[aria-live], [role]")).toBeNull()
})

it("shows the difference from the current time as soon as a new time arrives, without waiting for the timer", () => {
  const { container, rerender } = render(<Elapsed at="2026-12-22T05:19:55Z" />)
  vi.setSystemTime(new Date("2026-12-22T05:20:08Z"))
  rerender(<Elapsed at="2026-12-22T05:20:06Z" />)
  expect(lines(container)[0]).toBe("2s ago")
})
