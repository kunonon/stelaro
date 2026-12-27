import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { SavedSearchPanel } from "@/adapter/in/components/SavedSearchPanel"
import { renameSearch } from "@/domain/saved-search"

afterEach(cleanup)

function Panel({ onClose }: { onClose: () => void }) {
  const [searches, setSearches] = useState([
    { name: "one", query: "kind=Pod a" },
    { name: "two", query: "kind=Pod b" },
  ])
  return (
    <SavedSearchPanel
      mode="manage"
      query=""
      searches={searches}
      onSave={() => {}}
      onRename={(from, to) => setSearches(renameSearch(searches, from, to))}
      onDelete={() => {}}
      onClose={onClose}
    />
  )
}
const button = (name: string) => screen.getByRole("button", { name })
const field = () => screen.getByRole("textbox", { name: "New name for two" })

it("renaming is canceled alone with Escape, and on finishing returns to that row's Rename", () => {
  const onClose = vi.fn()
  render(<Panel onClose={onClose} />)

  fireEvent.click(button("Rename two"))
  fireEvent.change(field(), { target: { value: "typo" } })
  fireEvent.keyDown(field(), { key: "Escape" })
  expect(onClose).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(button("Rename two"))

  fireEvent.click(button("Rename two"))
  fireEvent.click(button("Cancel"))
  expect(document.activeElement).toBe(button("Rename two"))

  fireEvent.click(button("Rename two"))
  fireEvent.change(field(), { target: { value: "three" } })
  fireEvent.submit(field())
  expect(document.activeElement).toBe(button("Rename three"))

  fireEvent.keyDown(button("Rename three"), { key: "Escape" })
  expect(onClose).toHaveBeenCalledTimes(1)
})
