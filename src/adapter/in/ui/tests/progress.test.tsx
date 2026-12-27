import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { Progress } from "@/adapter/in/ui/progress"

afterEach(cleanup)

const bar = () => screen.getByRole("progressbar", { name: "Loading" })
const fill = () =>
  (bar().querySelector("[data-slot=progress-indicator]") as HTMLElement).style
    .width

it("announces with the progressbar role and name, and puts value and max in aria-valuenow and aria-valuemax", () => {
  render(<Progress aria-label="Loading" value={2} max={4} />)
  expect(bar().getAttribute("aria-valuenow")).toBe("2")
  expect(bar().getAttribute("aria-valuemax")).toBe("4")
  expect(bar().getAttribute("aria-valuemin")).toBe("0")
  expect(fill()).toBe("50%")
})

it("clamps a value outside the range or NaN into 0 to max when drawing", () => {
  const { rerender } = render(
    <Progress aria-label="Loading" value={Number.NaN} max={4} />,
  )
  expect(bar().getAttribute("aria-valuenow")).toBe("0")
  expect(fill()).toBe("0%")
  rerender(<Progress aria-label="Loading" value={9} max={4} />)
  expect(bar().getAttribute("aria-valuenow")).toBe("4")
  expect(fill()).toBe("100%")
  rerender(<Progress aria-label="Loading" value={-1} max={4} />)
  expect(bar().getAttribute("aria-valuenow")).toBe("0")
})

it("with max 0 or less or NaN, aria-valuemax is positive and the width is 0%", () => {
  const { rerender } = render(
    <Progress aria-label="Loading" value={0} max={0} />,
  )
  expect(bar().getAttribute("aria-valuemax")).toBe("1")
  expect(bar().getAttribute("aria-valuenow")).toBe("0")
  expect(fill()).toBe("0%")
  rerender(<Progress aria-label="Loading" value={0} max={Number.NaN} />)
  expect(bar().getAttribute("aria-valuemax")).toBe("1")
  expect(fill()).toBe("0%")
})
