import { fireEvent, render, screen } from "@testing-library/react"
import { expect, it } from "vitest"
import { LineChart } from "@/adapter/in/ui/line-chart"
import { linePath, nearest } from "@/adapter/in/ui/line-chart-path"

const same = (value: number) => value

it("breaks the line where the spacing is wide, and keeps a lone point visible", () => {
  const points = [0, 1, 5, 9, 10].map((at) => ({ at, value: at }))
  expect(linePath(points, 1.5, same, same)).toBe(
    "M0.00 0.00L1.00 1.00M5.00 5.00h0.4M9.00 9.00L10.00 10.00",
  )
  expect(linePath([], 1, same, same)).toBe("")
})

it("does not substitute a nearby point for the value at a distant time", () => {
  const points = [
    { at: 0, value: 1 },
    { at: 10, value: 2 },
  ]
  expect(nearest(points, 9, 2)?.value).toBe(2)
  expect(nearest(points, 5, 2)).toBeNull()
})

it("reads the value at a selected time", () => {
  render(
    <LineChart
      label="CPU of app"
      lines={[
        {
          name: "Usage",
          look: "main",
          points: [
            { at: 0, value: 5 },
            { at: 40, value: 7 },
          ],
        },
        { name: "Limits", look: "dashed", points: [{ at: 40, value: 9 }] },
      ]}
      marks={[{ at: 10, name: "Restart", alert: true }]}
      from={0}
      to={100}
      step={10}
      top={10}
      format={(value) => `${value}m`}
      formatTime={(at) => `t${at}`}
    />,
  )
  const slider = screen.getByRole("slider", { name: "CPU of app at a time" })
  // If none is selected, the last value.
  expect(slider.getAttribute("aria-valuetext")).toBe("t40, Usage 7m, Limits 9m")
  expect(screen.getByText("From t0 to t100. Restart at t10.")).toBeTruthy()
  fireEvent.change(slider, { target: { value: "10" } })
  expect(slider.getAttribute("aria-valuetext")).toBe(
    "t10, Usage 5m, Limits No data, Restart",
  )
  fireEvent.blur(slider)
  expect(slider.getAttribute("aria-valuetext")).toBe("t40, Usage 7m, Limits 9m")
})
