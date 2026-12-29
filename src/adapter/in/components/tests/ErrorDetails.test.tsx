import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { ErrorDetails } from "@/adapter/in/components/ErrorDetails"

afterEach(cleanup)

it("shows the original message of a lost connection only when opened", () => {
  render(
    <ErrorDetails
      error={
        "The connection to the cluster closed unexpectedly\nDetails: IO error: peer closed"
      }
    />,
  )
  expect(screen.queryByText("IO error: peer closed")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Error details" }))
  expect(screen.getByText("IO error: peer closed")).toBeTruthy()
})

it("shows nothing for a reason with no original message attached", () => {
  const { container } = render(<ErrorDetails error="exit code 1" />)
  expect(container.childElementCount).toBe(0)
})
