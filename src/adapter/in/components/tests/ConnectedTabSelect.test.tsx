import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  type ConnectedTab,
  ConnectedTabSelect,
} from "@/adapter/in/components/ConnectedTabSelect"
import { READ_ONLY } from "@/domain/write-access"

afterEach(cleanup)

const TABS: ConnectedTab[] = [
  { id: "tab-1", name: "dev", access: READ_ONLY },
  {
    id: "tab-2",
    name: "prod",
    access: { kind: "writable", scope: { kind: "all" }, until: null },
  },
  { id: "tab-3", name: "kind-kind (10.0.0.5:6443)", access: null },
]

function setup(tabs: ConnectedTab[], value: string | null) {
  const onChange = vi.fn()
  render(
    <ConnectedTabSelect
      aria-label="Compare with"
      tabs={tabs}
      value={value}
      onChange={onChange}
    />,
  )
  const select = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Compare with",
  })
  const options = [...select.options].map((option) => option.text)
  return { onChange, select, options }
}

it("can be selected, showing the connection name and Read-only, Writable, or unread", () => {
  const { onChange, select, options } = setup(TABS, "tab-1")
  expect(options).toEqual([
    "dev (Read-only)",
    "prod (Writable)",
    "kind-kind (10.0.0.5:6443) (Unknown)",
  ])
  expect(select.value).toBe("tab-1")
  fireEvent.change(select, { target: { value: "tab-2" } })
  expect(onChange).toHaveBeenCalledExactlyOnceWith("tab-2")
})

it("does not appear to select another tab when none is chosen or when the chosen tab is closed", () => {
  for (const value of [null, "closed"]) {
    const { select, options } = setup(TABS, value)
    expect(select.value).toBe("")
    expect(options[0]).toBe("Select a connected tab")
    cleanup()
  }
})

it("says so when there is no connected tab", () => {
  expect(setup([], null).options).toEqual(["No connected tabs"])
})
