import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { PaneResult } from "@/adapter/in/components/PaneResult"

afterEach(cleanup)

it("shows progress and completion inside an always-rendered container", () => {
  const { rerender } = render(<PaneResult result={null} />)
  const status = screen.getByRole("status")
  rerender(
    <PaneResult
      result={{ tone: "progress", text: "Restarting: 2 of 3 updated" }}
    />,
  )
  expect(status.textContent).toBe("Restarting: 2 of 3 updated")
  rerender(<PaneResult result={{ tone: "done", text: "Restarted" }} />)
  expect(status.textContent).toBe("Restarted")
  expect(screen.queryByRole("alert")).toBeNull()
})

it("the line while sending shows elapsed seconds after 3 seconds and removes them when done", () => {
  vi.useFakeTimers()
  try {
    const { rerender } = render(
      <PaneResult result={{ tone: "progress", text: "Resuming" }} />,
    )
    act(() => void vi.advanceTimersByTime(2_000))
    expect(screen.queryByText("2s")).toBeNull()
    act(() => void vi.advanceTimersByTime(2_000))
    expect(screen.getByText("4s").getAttribute("aria-hidden")).toBe("true")
    rerender(<PaneResult result={{ tone: "done", text: "Resumed" }} />)
    expect(screen.queryByText("4s")).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it("shows failures with the reason as an alert, and moves focus to the title when closed", () => {
  const onDismiss = vi.fn()
  render(
    <div role="dialog">
      <h2 tabIndex={-1}>web</h2>
      <PaneResult
        result={{
          tone: "failed",
          text: "Could not restart web.",
          detail: "Forbidden",
          onDismiss,
        }}
      />
    </div>,
  )
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not restart web. Forbidden",
  )
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  expect(onDismiss).toHaveBeenCalledTimes(1)
  expect(document.activeElement).toBe(screen.getByRole("heading"))
})

it("a line that stopped reading shows no spinner and resumes with Check again. Focus moves to the title", () => {
  const onCheckAgain = vi.fn()
  const { container } = render(
    <div role="dialog">
      <h2 tabIndex={-1}>web</h2>
      <PaneResult
        result={{ tone: "note", text: "Stopped checking.", onCheckAgain }}
      />
    </div>,
  )
  expect(container.querySelector(".animate-spin")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Check again" }))
  expect(onCheckAgain).toHaveBeenCalledTimes(1)
  expect(document.activeElement).toBe(screen.getByRole("heading"))
})

it("on a line outside a pane, moves the focus of a button removed on press to the tab content", () => {
  render(
    <div role="tabpanel" tabIndex={-1}>
      <PaneResult
        result={{ tone: "done", text: "Drained n1", onDismiss: () => {} }}
      />
    </div>,
  )
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  expect(document.activeElement).toBe(screen.getByRole("tabpanel"))
})
