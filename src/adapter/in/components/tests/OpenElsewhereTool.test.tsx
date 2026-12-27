import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { OpenElsewhereTool } from "@/adapter/in/components/tools/OpenElsewhereTool"

afterEach(cleanup)

it("moves focus to Open when Cancel is removed after checking finishes or is canceled", () => {
  const tool = (checking: boolean) => (
    <OpenElsewhereTool
      elsewhere={{
        tabs: [],
        tabId: null,
        onTabChange: vi.fn(),
        blocked: null,
        checking,
        onOpen: vi.fn(),
        onCancel: vi.fn(),
      }}
      what={[]}
    />
  )
  const { rerender } = render(tool(true))
  screen.getByRole("button", { name: "Cancel" }).focus()
  rerender(tool(false))
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Open" }),
  )
})
