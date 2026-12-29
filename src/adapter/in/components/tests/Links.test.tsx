import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it } from "vitest"
import { Links } from "@/adapter/in/components/settings/Links"
import type { SavedLink } from "@/domain/settings"

afterEach(cleanup)

let saved: SavedLink[] = []

function Held() {
  const [links, setLinks] = useState<SavedLink[]>([])
  saved = links
  return <Links links={links} onChange={setLinks} />
}

const box = (name: string | RegExp) =>
  screen.getByRole<HTMLInputElement>("textbox", { name })
const type = (name: string | RegExp, value: string) =>
  fireEvent.change(box(name), { target: { value } })
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }))

it("registers after confirming display name, URL, kind, and context, then edits and removes", () => {
  render(<Held />)
  press("Add link")
  expect(screen.getByRole("alert").textContent).toBe("Enter a display name.")
  type("Display name", "Dashboards")
  type("URL", "https://{name}.example.com/")
  press("Add link")
  expect(screen.getByRole("alert").textContent).toBe(
    "Placeholders can't be used in the host part of the URL.",
  )
  expect(box("URL").getAttribute("aria-invalid")).toBe("true")
  type("URL", "https://grafana.example.com/?n={name}")
  type(/^Kinds/, "deployment\nRollout")
  press("Add link")
  expect(screen.getByRole("alert").textContent).toContain(
    'Unknown kind "Rollout".',
  )
  type(/^Kinds/, "deployment\nargoproj.io/Rollout")
  type(/^Contexts/, "prod\n\nprod")
  press("Add link")
  expect(saved).toEqual([
    {
      label: "Dashboards",
      url: "https://grafana.example.com/?n={name}",
      kinds: ["apps/Deployment", "argoproj.io/Rollout"],
      contexts: ["prod"],
    },
  ])
  expect(box("Display name").value).toBe("")

  press("Edit Dashboards")
  expect(box("URL").value).toBe("https://grafana.example.com/?n={name}")
  type("Display name", "Graphs")
  press("Save link")
  expect(saved.map((link) => link.label)).toEqual(["Graphs"])

  press("Remove Graphs")
  expect(saved).toEqual([])
  // The pressed row is removed, so move focus to the field.
  expect(document.activeElement).toBe(box("Display name"))
})
