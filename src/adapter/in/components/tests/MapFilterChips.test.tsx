import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { MapFilterChips } from "@/adapter/in/components/map/MapFilterChips"

afterEach(cleanup)

it("removes active filters one at a time or all with Clear all, without losing focus even when the last one is removed", () => {
  const onRemove = vi.fn()
  const onClear = vi.fn()
  const filters = [{ id: "text" as const, label: "Node: node-3" }]
  const { container, rerender } = render(
    <MapFilterChips filters={filters} onRemove={onRemove} onClear={onClear} />,
  )
  const chip = screen.getByRole("button", {
    name: "Remove filter Node: node-3",
  })
  fireEvent.click(chip)
  expect(onRemove).toHaveBeenCalledWith("text")
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }))
  expect(onClear).toHaveBeenCalledTimes(1)

  chip.focus()
  rerender(
    <MapFilterChips filters={[]} onRemove={onRemove} onClear={onClear} />,
  )
  expect(screen.queryByRole("button")).toBeNull()
  expect(document.activeElement).toBe(container.firstElementChild)
})
