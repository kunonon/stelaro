import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { Button } from "@/adapter/in/ui/button"
import { DropdownMenu, DropdownMenuItem } from "@/adapter/in/ui/dropdown-menu"

afterEach(cleanup)

function renderMenu() {
  const chosen = vi.fn()
  render(
    <DropdownMenu trigger={<Button>Open</Button>}>
      <DropdownMenuItem onSelect={() => chosen("first")}>
        First
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => chosen("second")}>
        Second
      </DropdownMenuItem>
    </DropdownMenu>,
  )
  return { chosen }
}

it("shows items when the button is pressed, reports the chosen item and closes", async () => {
  const { chosen } = renderMenu()
  expect(screen.queryByRole("menuitem")).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Open" }))
  const items = await screen.findAllByRole("menuitem")
  expect(items.map((item) => item.textContent)).toEqual(["First", "Second"])

  fireEvent.click(screen.getByRole("menuitem", { name: "Second" }))
  expect(chosen).toHaveBeenCalledExactlyOnceWith("second")
  await vi.waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
})

it("closes with Esc without choosing anything", async () => {
  const { chosen } = renderMenu()
  fireEvent.click(screen.getByRole("button", { name: "Open" }))
  const menu = await screen.findByRole("menu")

  fireEvent.keyDown(menu, { key: "Escape" })

  await vi.waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  expect(chosen).not.toHaveBeenCalled()
})
