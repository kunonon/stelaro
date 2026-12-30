import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { StatusBar } from "@/adapter/in/components/StatusBar"

afterEach(() => {
  cleanup()
})

it("sets aria-controls only while the log is open", () => {
  const { rerender } = render(
    <StatusBar
      running={0}
      logOpen={false}
      logId="log"
      onToggleLog={() => {}}
    />,
  )
  const toggle = screen.getByRole("button", { name: "Operation Log" })
  expect(toggle.getAttribute("aria-controls")).toBeNull()

  rerender(<StatusBar running={0} logOpen logId="log" onToggleLog={() => {}} />)
  expect(toggle.getAttribute("aria-controls")).toBe("log")
})

it("renders the running-operations live region even without operations, switching only its content", () => {
  const { rerender } = render(
    <StatusBar
      running={0}
      logOpen={false}
      logId="log"
      onToggleLog={() => {}}
    />,
  )
  const status = screen.getByRole("status")
  expect(status.textContent).toBe("")

  rerender(
    <StatusBar
      running={2}
      logOpen={false}
      logId="log"
      onToggleLog={() => {}}
    />,
  )
  // The text arrives in the same element.
  expect(screen.getByRole("status")).toBe(status)
  expect(status.textContent).toBe("2 operations in progress")
})

it("orders items as MCP, waiting work, transfers, forwards, Operation Log, regardless of the order passed", () => {
  render(
    <StatusBar
      running={0}
      logOpen={false}
      logId="log"
      onToggleLog={() => {}}
      items={{
        forwards: <button type="button">forwards</button>,
        transfers: <button type="button">transfers</button>,
        waiting: <button type="button">waiting</button>,
        mcp: <button type="button">mcp</button>,
      }}
    />,
  )
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["mcp", "waiting", "transfers", "forwards", "Operation Log"])
})
