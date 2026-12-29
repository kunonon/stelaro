import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { Button } from "@/adapter/in/ui/button"

afterEach(cleanup)

it("has hover color and press sink while pressable", () => {
  render(<Button variant="ghost">Run</Button>)
  const { className } = screen.getByRole("button", { name: "Run" })
  expect(className).toContain("hover:bg-hover")
  // Hovering while pressed or open does not weaken the selected background.
  expect(className).toContain("aria-pressed:hover:bg-selected-hover")
  expect(className).toContain("active:not-aria-[haspopup]:translate-y-px")
})

it("drops hover color and press sink while unpressable via focusableWhenDisabled", () => {
  render(
    <Button variant="ghost" disabled focusableWhenDisabled>
      Run
    </Button>,
  )
  const button = screen.getByRole("button", { name: "Run" })
  expect(button.getAttribute("aria-disabled")).toBe("true")
  expect(button.className).not.toContain("hover:bg-hover")
  expect(button.className).not.toContain("hover:bg-selected-hover")
  expect(button.className).not.toContain("translate-y-px")
})

it("a button that is only disabled has the same classes as while pressable, as before", () => {
  render(
    <Button variant="outline" disabled>
      Run
    </Button>,
  )
  expect(screen.getByRole("button", { name: "Run" }).className).toContain(
    "hover:bg-hover",
  )
})

it("a text link has no border, so its focus ring is not semi-transparent", () => {
  render(
    <Button variant="link" size="text">
      web
    </Button>,
  )
  const classes = screen.getByRole("button", { name: "web" }).className
  expect(classes.split(" ")).toContain("focus-visible:ring-ring")
  expect(classes).not.toContain("focus-visible:ring-ring/50")
})
