import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ReadOnlyToggle } from "@/adapter/in/components/ReadOnlyToggle"
import { READ_ONLY, type WriteAccess } from "@/domain/write-access"

const NOW = new Date(2026, 11, 23, 18, 2).getTime()
const WRITABLE: WriteAccess = {
  kind: "writable",
  scope: { kind: "all" },
  until: null,
}

// Text of the element that aria-describedby points to.
function description(toggle: HTMLElement): string | null {
  const id = toggle.getAttribute("aria-describedby")
  return id ? (document.getElementById(id)?.textContent ?? null) : null
}

afterEach(() => {
  cleanup()
})

it("is a button, not a switch, and its accessible name is the same as the visible wording (Read-only or Writable)", () => {
  const onChange = vi.fn()
  const { rerender } = render(
    <ReadOnlyToggle
      access={READ_ONLY}
      now={NOW}
      locked={false}
      pending={false}
      onChange={onChange}
    />,
  )
  expect(screen.queryByRole("switch")).toBeNull()
  const toggle = screen.getByRole("button", { name: "Read-only" })
  expect(toggle.hasAttribute("aria-checked")).toBe(false)
  expect(toggle.hasAttribute("aria-label")).toBe(false)
  expect(toggle.textContent).toBe("Read-only")
  expect(description(toggle)).toBe(
    "This tab is read-only. Kubernetes objects cannot be changed from this tab. Port forwards and downloads still work. Click to allow changes in this tab.",
  )
  fireEvent.click(toggle)
  expect(onChange).toHaveBeenCalledWith(false)

  rerender(
    <ReadOnlyToggle
      access={WRITABLE}
      now={NOW}
      locked={false}
      pending={false}
      onChange={onChange}
    />,
  )
  expect(screen.queryByRole("button", { name: "Read-only" })).toBeNull()
  const writable = screen.getByRole("button", { name: "Writable" })
  expect(writable.textContent).toBe("Writable")
  expect(description(writable)).toBe(
    "This tab can change the cluster. Click to make this tab read-only.",
  )
  fireEvent.click(writable)
  expect(onChange).toHaveBeenLastCalledWith(true)
})

it("while the readonly value cannot be read, a readonly tab does not switch when pressed and receives focus so the reason can be read as a description", () => {
  const onChange = vi.fn()
  render(
    <ReadOnlyToggle
      access={READ_ONLY}
      now={NOW}
      locked
      pending={false}
      onChange={onChange}
    />,
  )
  const toggle = screen.getByRole("button", { name: "Read-only" })
  expect(toggle.getAttribute("aria-disabled")).toBe("true")
  expect(toggle.hasAttribute("disabled")).toBe(false)
  expect(description(toggle)).toBe(
    "The read-only state could not be read, so tabs stay read-only.",
  )
  fireEvent.click(toggle)
  expect(onChange).not.toHaveBeenCalled()
})

it("cannot press on a Writable tab either while the readonly value cannot be read", () => {
  const onChange = vi.fn()
  render(
    <ReadOnlyToggle
      access={WRITABLE}
      now={NOW}
      locked
      pending={false}
      onChange={onChange}
    />,
  )
  const toggle = screen.getByRole("button", { name: "Writable" })
  expect(toggle.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(toggle)
  expect(onChange).not.toHaveBeenCalled()
})

it("cannot be pressed while a switch request is in progress", () => {
  const onChange = vi.fn()
  render(
    <ReadOnlyToggle
      access={READ_ONLY}
      now={NOW}
      locked={false}
      pending
      onChange={onChange}
    />,
  )
  const toggle = screen.getByRole("button", { name: "Read-only" })
  expect(toggle.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(toggle)
  expect(onChange).not.toHaveBeenCalled()
})

it("omits the pointer hover color change while it cannot be pressed, and applies it while it can", () => {
  const { rerender } = render(
    <ReadOnlyToggle
      access={READ_ONLY}
      now={NOW}
      locked
      pending={false}
      onChange={() => {}}
    />,
  )
  expect(
    screen.getByRole("button", { name: "Read-only" }).className,
  ).not.toContain("hover:")

  rerender(
    <ReadOnlyToggle
      access={READ_ONLY}
      now={NOW}
      locked={false}
      pending={false}
      onChange={() => {}}
    />,
  )
  const readOnly = screen.getByRole("button", { name: "Read-only" }).className
  expect(readOnly).toContain("hover:bg-success/20")
  // The ghost hover makes the text foreground, so keep the green text while Read-only.
  expect(readOnly).toContain("hover:text-success")
  expect(readOnly).not.toContain("hover:text-foreground")
})

it("when scope and duration are limited, shows the namespace and remaining time in the wording, and writes in the description that terminals cannot be limited, and the end time", () => {
  const name = (access: WriteAccess) => {
    cleanup()
    render(
      <ReadOnlyToggle
        access={access}
        now={NOW}
        locked={false}
        pending={false}
        onChange={() => {}}
      />,
    )
    return screen.getByRole("button")
  }
  const until = new Date(2026, 11, 23, 18, 30).getTime()
  const limited = name({
    kind: "writable",
    scope: { kind: "namespace", name: "team-a" },
    until,
  })
  expect(limited.textContent).toBe("Writable: team-a · 28 min")
  expect(description(limited)).toBe(
    "This tab can change only namespace team-a. Commands run in a shell are not limited to it. It becomes read-only at 18:30. Click to make this tab read-only.",
  )
  expect(name({ ...WRITABLE, until }).textContent).toBe("Writable · 28 min")
})
