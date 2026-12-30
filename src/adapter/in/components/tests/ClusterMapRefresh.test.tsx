import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { StatefulClusterMap as ClusterMap } from "@/adapter/in/components/tests/StatefulClusterMap"

afterEach(cleanup)

const refreshButton = (loading: boolean, reading: boolean) => {
  render(
    <ClusterMap
      data={null}
      loading={loading}
      progress={null}
      reading={reading}
      error=""
      onRefresh={() => {}}
      onOpen={() => {}}
      onShowNamespace={() => {}}
    />,
  )
  return screen.getByRole<HTMLButtonElement>("button", { name: "Refresh" })
}

it("does not allow Refresh while re-reading in the background", () => {
  expect(refreshButton(false, true).getAttribute("aria-disabled")).toBe("true")
})

it("allows Refresh while not reading", () => {
  expect(refreshButton(false, false).getAttribute("aria-disabled")).not.toBe(
    "true",
  )
})

it("keeps focus on Refresh when pressing it starts a re-read", () => {
  const props = {
    data: null,
    loading: false,
    progress: null,
    error: "",
    onRefresh: () => {},
    onOpen: () => {},
    onShowNamespace: () => {},
  }
  const { rerender } = render(<ClusterMap {...props} reading={false} />)
  const button = screen.getByRole("button", { name: "Refresh" })
  button.focus()
  rerender(<ClusterMap {...props} reading={true} />)
  expect(document.activeElement).toBe(button)
  // The disabled attribute would drop focus. Blocking with aria-disabled alone is what keeps focus.
  expect(button.getAttribute("aria-disabled")).toBe("true")
  expect(button.hasAttribute("disabled")).toBe(false)
})
