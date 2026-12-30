import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  ListHeader,
  type ListHeaderProps,
} from "@/adapter/in/components/ListHeader"
import { READ_ONLY_REASON } from "@/adapter/in/components/read-only-text"

afterEach(cleanup)

const renderHeader = (props: Partial<ListHeaderProps> = {}) =>
  render(
    <ListHeader
      title="Pods"
      count="12 items"
      loading={false}
      onRefresh={() => {}}
      {...props}
    />,
  )
const buttons = () =>
  screen
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? button.textContent)

it("shows no menu with no content", () => {
  renderHeader({
    view: { options: [], value: "list", onChange: () => {} },
    create: { onSelect: () => {}, readOnly: false, entries: [] },
    more: [],
  })
  expect(buttons()).toEqual(["New", "Refresh"])
})

it("orders View, New, Display, Refresh, More, with the attention count next to the count and the age next to Refresh", () => {
  const onAttention = vi.fn()
  renderHeader({
    attention: { text: "7 need attention", onSelect: onAttention },
    view: {
      options: [
        { id: "list", label: "List" },
        { id: "cause", label: "By cause" },
      ],
      value: "list",
      onChange: () => {},
    },
    create: {
      onSelect: () => {},
      readOnly: false,
      entries: [{ id: "yaml", label: "New From YAML…", select: () => {} }],
    },
    display: { rowDensity: "standard", onRowDensityChange: () => {} },
    age: "4 min old",
    more: [{ id: "copy", label: "Copy table", select: () => {} }],
  })
  expect(buttons()).toEqual([
    "7 need attention",
    "View",
    "New",
    "More ways to create",
    "Display",
    "Refresh",
    "More",
  ])
  expect(screen.getByText("4 min old")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "7 need attention" }))
  expect(onAttention).toHaveBeenCalledTimes(1)
})

it("View shows the selected view and gives the reason for views that cannot be chosen", async () => {
  const onChange = vi.fn()
  renderHeader({
    view: {
      options: [
        { id: "list", label: "List" },
        { id: "cause", label: "By cause" },
        {
          id: "unused",
          label: "Unused check",
          disabled: "Narrow to one namespace first",
        },
      ],
      value: "list",
      onChange,
    },
  })
  fireEvent.click(screen.getByRole("button", { name: "View" }))
  const list = await screen.findByRole("menuitemradio", { name: "List" })
  expect(list.getAttribute("aria-checked")).toBe("true")
  const unused = screen.getByRole("menuitemradio", { name: /^Unused check/ })
  expect(unused.textContent).toContain("Narrow to one namespace first")
  fireEvent.click(unused)
  expect(onChange).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole("menuitemradio", { name: "By cause" }))
  expect(onChange.mock.calls[0][0]).toBe("cause")
})

it("New creates directly when its main part is pressed, and other ways are chosen from the adjacent button", async () => {
  const onCreate = vi.fn()
  const fromYaml = vi.fn()
  renderHeader({
    create: {
      onSelect: onCreate,
      readOnly: false,
      entries: [{ id: "yaml", label: "New From YAML…", select: fromYaml }],
    },
  })
  fireEvent.click(screen.getByRole("button", { name: "New" }))
  expect(onCreate).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole("button", { name: "More ways to create" }))
  fireEvent.click(await screen.findByRole("menuitem"))
  await vi.waitFor(() => expect(fromYaml).toHaveBeenCalledTimes(1))
})

it("while readonly, also makes the other ways unselectable with a reason", async () => {
  const fromYaml = vi.fn()
  renderHeader({
    create: {
      onSelect: () => {},
      readOnly: true,
      entries: [{ id: "yaml", label: "New From YAML…", select: fromYaml }],
    },
  })
  const trigger = screen.getByRole("button", { name: "More ways to create" })
  fireEvent.click(trigger)
  const item = await screen.findByRole("menuitem")
  expect(item.textContent).toContain(READ_ONLY_REASON)
  expect(item.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(item)
  // A chosen item runs after closing finishes, so wait until it closes.
  fireEvent.keyDown(item, { key: "Escape" })
  await vi.waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull())
  expect(fromYaml).not.toHaveBeenCalled()
})

it("moves focus to the heading when the attention count button is removed while focused", () => {
  const header = (attention?: ListHeaderProps["attention"]) => (
    <ListHeader
      title="Pods"
      count="12 items"
      loading={false}
      onRefresh={() => {}}
      attention={attention}
    />
  )
  const { rerender } = render(
    header({ text: "7 need attention", onSelect: () => {} }),
  )
  screen.getByRole("button", { name: "7 need attention" }).focus()
  rerender(header())
  expect(document.activeElement).toBe(screen.getByRole("heading"))
})

it("items that decide for themselves whether they can be pressed stay selectable while the main part of New is disabled", async () => {
  const fromYaml = vi.fn()
  renderHeader({
    create: {
      onSelect: () => {},
      readOnly: true,
      entries: [
        {
          id: "yaml",
          label: "New From YAML…",
          disabled: null,
          select: fromYaml,
        },
      ],
    },
  })
  fireEvent.click(screen.getByRole("button", { name: "More ways to create" }))
  fireEvent.click(await screen.findByRole("menuitem"))
  await vi.waitFor(() => expect(fromYaml).toHaveBeenCalledTimes(1))
})
