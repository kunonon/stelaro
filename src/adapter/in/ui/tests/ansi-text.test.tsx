import { cleanup, render } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { AnsiText } from "@/adapter/in/ui/ansi-text"

afterEach(cleanup)

it("adds color and bold classes to colored segments, and textContent is the text without colors", () => {
  const { container } = render(
    <AnsiText text={"\x1b[32mINFO\x1b[0m ok \x1b[1;91mERROR\x1b[0m"} />,
  )
  expect(container.textContent).toBe("INFO ok ERROR")
  const spans = [...container.querySelectorAll("span")]
  expect(spans.map((span) => span.textContent)).toEqual([
    "INFO",
    " ok ",
    "ERROR",
  ])
  expect(spans[0].className).toBe("text-ansi-2")
  expect(spans[1].getAttribute("class")).toBeNull()
  expect(spans[2].className).toContain("text-ansi-9")
  expect(spans[2].className).toContain("font-semibold")
})

it("renders a body without ESC as a plain string without creating elements", () => {
  const { container } = render(<AnsiText text="plain [32m text" />)
  expect(container.innerHTML).toBe("plain [32m text")
})
