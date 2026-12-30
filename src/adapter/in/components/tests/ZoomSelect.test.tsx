import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ZoomSelect } from "@/adapter/in/components/settings/ZoomSelect"

afterEach(cleanup)

it("does not shrink the zoom field next to a long description", () => {
  render(<ZoomSelect zoom={100} error="" os="linux" onChange={vi.fn()} />)
  expect(
    screen.getByRole("combobox", { name: "Zoom" }).parentElement?.classList,
  ).toContain("shrink-0")
})
