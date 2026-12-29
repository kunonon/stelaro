import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"

beforeEach(() => vi.stubEnv("TZ", "Asia/Tokyo"))
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

const READ_AT = Date.parse("2026-12-22T05:10:10Z")

it("while closed, shows only the summary and draws neither content nor read time", () => {
  render(
    <OverviewSection
      id="x"
      title="References"
      summary="9, not checked"
      readAt={READ_AT}
    >
      body
    </OverviewSection>,
  )
  const heading = screen.getByRole("button", { name: "References" })
  expect(heading.getAttribute("aria-expanded")).toBe("false")
  expect(heading.closest("section")?.textContent).toBe(
    "References9, not checked",
  )
})

it("while open, shows the problem summary, read time, reason and content", () => {
  render(
    <OverviewSection
      id="x"
      title="References"
      summary="9"
      problem="2 missing"
      error="Could not refresh"
      readAt={READ_AT}
      initiallyOpen
    >
      body
    </OverviewSection>,
  )
  const heading = screen.getByRole("button", { name: "References" })
  expect(heading.closest("section")?.textContent).toBe(
    "References2 missingRead at 2026-12-22 14:10:10Could not refreshbody",
  )
  // Problems are conveyed by differently shaped dots and words, not only color
  expect(document.querySelector('[data-tone="failing"]')).toBeTruthy()
  const note = heading.getAttribute("aria-describedby") ?? ""
  expect(document.getElementById(note)?.textContent).toBe("2 missing")
})

it("when a background re-read removes the section, moves focus inside it to the overview panel", () => {
  const view = (shown: boolean) => (
    <div role="tabpanel" tabIndex={-1}>
      {shown && <OverviewSection id="x" title="Taints" />}
    </div>
  )
  const { rerender } = render(view(true))
  screen.getByRole("button", { name: "Taints" }).focus()
  rerender(view(false))
  expect(document.activeElement).toBe(screen.getByRole("tabpanel"))
})

it("keeps in the heading that the content could not be read, even when closed", () => {
  render(<OverviewSection id="x" title="Resources" error="forbidden" />)
  const heading = screen.getByRole("button", { name: "Resources" })
  expect(heading.closest("section")?.textContent).toBe(
    "ResourcesCould not read",
  )
  expect(document.querySelector('[data-tone="failing"]')).toBeTruthy()
})
