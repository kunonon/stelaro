import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { EntryMenu } from "@/adapter/in/components/EntryMenu"
import { Button } from "@/adapter/in/ui/button"
import { MoreIcon } from "@/adapter/in/ui/icons"
import { Tooltip, TooltipProvider } from "@/adapter/in/ui/tooltip"

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function hover(element: HTMLElement) {
  fireEvent.pointerEnter(element, { pointerType: "mouse" })
  fireEvent.mouseEnter(element)
  fireEvent.mouseMove(element)
}

function leave(element: HTMLElement) {
  fireEvent.pointerLeave(element, { pointerType: "mouse" })
  fireEvent.mouseLeave(element)
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

function Pair() {
  return (
    <>
      <Tooltip content="First tip">
        <Button>First</Button>
      </Tooltip>
      <Tooltip content="Second tip">
        <Button>Second</Button>
      </Tooltip>
    </>
  )
}

it("inside a Provider, moving to the neighbor after the first one appears shows it without waiting", () => {
  render(
    <TooltipProvider>
      <Pair />
    </TooltipProvider>,
  )
  const first = screen.getByRole("button", { name: "First" })
  const second = screen.getByRole("button", { name: "Second" })

  hover(first)
  advance(299)
  expect(screen.queryByText("First tip")).toBeNull()
  advance(1)
  expect(screen.getByText("First tip")).toBeTruthy()

  leave(first)
  advance(50)
  hover(second)
  advance(0)
  expect(screen.getByText("Second tip")).toBeTruthy()
})

it("without a Provider, waits 300ms every time the pointer moves to a neighbor", () => {
  render(<Pair />)
  const first = screen.getByRole("button", { name: "First" })
  const second = screen.getByRole("button", { name: "Second" })

  hover(first)
  advance(300)
  expect(screen.getByText("First tip")).toBeTruthy()

  leave(first)
  advance(50)
  hover(second)
  advance(0)
  expect(screen.queryByText("Second tip")).toBeNull()
  advance(300)
  expect(screen.getByText("Second tip")).toBeTruthy()
})

it("shows the name of an icon-only menu button on hover, and opens the menu on press", () => {
  render(
    <TooltipProvider>
      <EntryMenu
        label="More"
        icon={<MoreIcon />}
        entries={[{ id: "copy", label: "Copy table", select: vi.fn() }]}
      />
    </TooltipProvider>,
  )
  const trigger = screen.getByRole("button", { name: "More" })

  hover(trigger)
  advance(300)
  expect(
    screen.getByText("More", { selector: "[data-slot=tooltip-content]" }),
  ).toBeTruthy()

  fireEvent.click(trigger)
  advance(0)
  expect(screen.getByRole("menuitem", { name: "Copy table" })).toBeTruthy()
})
