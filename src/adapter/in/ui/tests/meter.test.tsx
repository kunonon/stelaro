import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { Meter } from "@/adapter/in/ui/meter"

afterEach(cleanup)

const valueNow = () => screen.getByRole("meter").getAttribute("aria-valuenow")

it("clamps a fill outside the range or NaN into 0 to 1 when drawing", () => {
  const { rerender } = render(<Meter aria-label="CPU" fill={Number.NaN} />)
  expect(valueNow()).toBe("0")
  rerender(<Meter aria-label="CPU" fill={3} />)
  expect(valueNow()).toBe("100")
  rerender(<Meter aria-label="CPU" fill={-1} />)
  expect(valueNow()).toBe("0")
})
