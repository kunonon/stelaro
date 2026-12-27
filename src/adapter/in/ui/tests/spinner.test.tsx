import { cleanup, render } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { Spinner } from "@/adapter/in/ui/spinner"

afterEach(cleanup)

it("blinks slowly without spinning when reduced motion is set", () => {
  const { container } = render(<Spinner />)
  const classes =
    container.querySelector('[data-slot="spinner"]')?.getAttribute("class") ??
    ""
  expect(classes.split(" ")).toEqual(
    expect.arrayContaining([
      "motion-safe:animate-spin",
      "motion-reduce:animate-pulse",
    ]),
  )
  // No setting-independent spin is left.
  expect(classes.split(" ")).not.toContain("animate-spin")
})
