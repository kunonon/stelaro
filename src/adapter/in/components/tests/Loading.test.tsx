import { act, cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Loading } from "@/adapter/in/components/Loading"

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it("shows elapsed seconds after 3 seconds, without making that part an announcement target", () => {
  render(<Loading />)
  // Before 3 seconds, no seconds are shown.
  act(() => {
    vi.advanceTimersByTime(2000)
  })
  expect(screen.queryByText("2s")).toBeNull()
  act(() => {
    vi.advanceTimersByTime(2000)
  })
  const elapsed = screen.getByText("4s")
  expect(elapsed.getAttribute("aria-hidden")).toBe("true")
  expect(screen.getByRole("status").getAttribute("aria-hidden")).toBeNull()
})

it("computes elapsed seconds from the time difference even when the timer is throttled", () => {
  render(<Loading />)
  // State where only the clock has advanced 10 seconds and the timer has been called only once.
  act(() => {
    vi.setSystemTime(Date.now() + 10_000)
    vi.advanceTimersByTime(1000)
  })
  expect(screen.getByText("11s")).toBeTruthy()
})
