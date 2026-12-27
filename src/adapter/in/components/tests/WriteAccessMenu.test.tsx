import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { WriteAccessMenu } from "@/adapter/in/components/WriteAccessMenu"
import { READ_ONLY, type WriteAccess } from "@/domain/write-access"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const NOW = new Date(2026, 11, 23, 18, 2).getTime()
const button = (name: string) => screen.getByRole("button", { name })

function open(access: WriteAccess, suggest = () => "team-a") {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW })
  const onChange = vi.fn()
  const menu = (suggest: () => string) => (
    <WriteAccessMenu
      access={access}
      now={NOW}
      disabled={false}
      suggest={suggest}
      onChange={onChange}
    />
  )
  const { rerender } = render(menu(suggest))
  fireEvent.click(button("Limit where and how long this tab can make changes"))
  return { onChange, rerender: (next: () => string) => rerender(menu(next)) }
}

it("fixes the scope choices to those at open time and states that terminals cannot be limited", () => {
  const { onChange, rerender } = open(READ_ONLY)
  expect(button("Only team-a").getAttribute("aria-pressed")).toBe("true")
  screen.getByText("Commands run in a shell are not limited to this namespace.")
  // It is not replaced when the open resource changes while the menu is open
  rerender(() => "team-b")
  fireEvent.click(button("Make writable"))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    kind: "writable",
    scope: { kind: "namespace", name: "team-a" },
    until: null,
  })
})

it("choosing a duration states what expires and when before confirming", () => {
  const { onChange } = open(READ_ONLY)
  fireEvent.click(button("All namespaces"))
  fireEvent.click(button("30 min"))
  screen.getByText(
    "Ends at 18:32 (in 30 min). This tab then becomes read-only, and open shells and uploads stop. Unsaved YAML stays.",
  )
  fireEvent.click(button("Make writable"))
  expect(onChange).toHaveBeenCalledWith({
    kind: "writable",
    scope: { kind: "all" },
    until: NOW + 30 * 60_000,
  })
})

it("an end time already past is labelled as the next day, and a half-typed one cannot be confirmed", () => {
  const { onChange } = open(READ_ONLY)
  // An empty field is drawn as if it held a time, so it is not shown until chosen, and when shown
  // it has a value
  expect(screen.queryByLabelText("End time")).toBeNull()
  fireEvent.click(button("Until"))
  const end = screen.getByLabelText<HTMLInputElement>("End time")
  expect(end.value).toBe("19:02")
  fireEvent.change(end, { target: { value: "" } })
  expect(button("Make writable").getAttribute("aria-disabled")).toBe("true")
  fireEvent.change(end, { target: { value: "18:00" } })
  screen.getByText(/^Ends tomorrow at 18:00 \(in 23 h 58 min\)/)
  fireEvent.click(button("Make writable"))
  expect(onChange.mock.calls[0][0].until).toBe(
    new Date(2026, 11, 24, 18, 0).getTime(),
  )
})

it("while Writable, offers no scope choice and changes only the expiry", () => {
  const access: WriteAccess = {
    kind: "writable",
    scope: { kind: "namespace", name: "team-a" },
    until: NOW + 5 * 60_000,
  }
  const { onChange } = open(access)
  expect(screen.queryByRole("button", { name: "All namespaces" })).toBeNull()
  screen.getByText(
    "Only team-a. To choose something else, make this tab read-only first.",
  )
  screen.getByText(/^Ends at 18:07 \(in 5 min\)/)
  fireEvent.click(button("No limit"))
  fireEvent.click(button("Change time limit"))
  expect(onChange).toHaveBeenCalledWith({ ...access, until: null })
})
