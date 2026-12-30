import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { SpanBar } from "@/adapter/in/ui/span-bar"

afterEach(cleanup)

const bar = () => screen.getByRole("img", { name: "Init: from 1s to 3s" })
const range = () => {
  const { left, width } = (
    bar().querySelector("[data-slot=span-bar-range]") as HTMLElement
  ).style
  return [left, width]
}
const show = (from: number | null, to: number) => (
  <SpanBar aria-label="Init: from 1s to 3s" state="done" from={from} to={to} />
)

it("fills from start to end and announces the name", () => {
  render(show(0.25, 0.75))
  expect(range()).toEqual(["min(25%, 100% - 0.125rem)", "50%"])
})

it("draws only the end position when the start is unknown, and pulls out-of-range and NaN to the ends", () => {
  const { rerender } = render(show(null, 0.5))
  expect(range()[1]).toBe("0%")
  rerender(show(-1, 9))
  expect(range()).toEqual(["min(0%, 100% - 0.125rem)", "100%"])
  rerender(show(Number.NaN, Number.NaN))
  expect(range()[1]).toBe("0%")
  // In reverse order, do not make the width negative.
  rerender(show(0.8, 0.2))
  expect(range()[1]).toBe("0%")
})

it("does not fill unknown intervals", () => {
  render(
    <SpanBar
      aria-label="Init: from 1s to 3s"
      state="unknown"
      from={0}
      to={1}
    />,
  )
  expect(bar().querySelector("[data-slot=span-bar-range]")).toBeNull()
})
