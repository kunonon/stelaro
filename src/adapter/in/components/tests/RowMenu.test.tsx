import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import { RowMenu } from "@/adapter/in/components/RowMenu"

afterEach(cleanup)

it("shows items in order, with lines between groups, reasons on items that cannot be pressed, and keys on items that have a row key", async () => {
  const logs = vi.fn()
  const remove = vi.fn()
  const entries: MenuEntry[] = [
    { id: "logs", label: "Logs", group: "open", key: "row.logs", select: logs },
    {
      id: "delete",
      label: "Delete",
      group: "remove",
      disabled: "Read-only",
      select: remove,
    },
  ]
  render(
    <RowMenu entries={entries}>
      <table>
        <tbody>
          <tr>
            <td>web</td>
          </tr>
        </tbody>
      </table>
    </RowMenu>,
  )
  fireEvent.contextMenu(screen.getByText("web"))

  // The key is not included in the name; it is conveyed with aria-keyshortcuts.
  const item = await screen.findByRole("menuitem", { name: "Logs" })
  expect(item.getAttribute("aria-keyshortcuts")).toBe("L")
  expect(item.textContent).toBe("LogsL")
  expect(screen.getAllByRole("separator")).toHaveLength(1)

  const blocked = screen.getByRole("menuitem", { name: /^Delete/ })
  expect(blocked.textContent).toBe("DeleteRead-only")
  fireEvent.click(blocked)
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(item)
  expect(logs).toHaveBeenCalledTimes(1)
})
