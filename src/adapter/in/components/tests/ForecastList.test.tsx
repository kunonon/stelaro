import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { ForecastList } from "@/adapter/in/components/ForecastList"

afterEach(cleanup)

it("collapses more than 40 lines of evidence and opens the rest with a button", () => {
  const details = Array.from({ length: 43 }, (_, index) => `line ${index + 1}`)
  render(
    <ForecastList
      items={[
        {
          id: "a",
          group: "traffic",
          tone: "warning",
          text: "Blocked",
          details,
        },
      ]}
    />,
  )
  expect(screen.getByText("line 40")).toBeDefined()
  expect(screen.queryByText("line 41")).toBeNull()
  fireEvent.click(
    screen.getByRole("button", { name: "Show 3 more lines: Blocked" }),
  )
  expect(screen.getByText("line 43")).toBeDefined()
})
