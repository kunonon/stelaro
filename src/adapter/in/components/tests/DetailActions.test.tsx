import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { DetailActions } from "@/adapter/in/components/DetailActions"
import type { DetailAction } from "@/adapter/in/hooks/useDetailActions"

afterEach(cleanup)

const action = (
  label: string,
  group: DetailAction["group"],
  rest: Partial<DetailAction> = {},
): DetailAction => ({
  id: label,
  label,
  group,
  primary: false,
  changes: false,
  disabled: null,
  select: () => {},
  ...rest,
})

function show(actions: DetailAction[], readOnly = false) {
  const onSelect = vi.fn()
  const view = (actions: DetailAction[], readOnly: boolean) => (
    <DetailActions actions={actions} readOnly={readOnly} onSelect={onSelect} />
  )
  const { rerender } = render(view(actions, readOnly))
  return {
    onSelect,
    update: (actions: DetailAction[]) => rerender(view(actions, readOnly)),
  }
}
const buttons = () =>
  screen.getAllByRole("button").map((button) => button.textContent)
const openMenu = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Actions" }))
  await screen.findByRole("menu")
}

it("limits buttons to 2 and puts the rest into Actions in the order change, move, inspect, keep, delete", async () => {
  const primary = { primary: true, changes: true }
  show([
    action("Delete", "remove"),
    action("Restart", "change", primary),
    action("Scale", "change", primary),
    action("Suspend", "change", primary),
    action("Copy summary…", "keep"),
    action("Show on map", "move"),
    action("Trace connection…", "inspect"),
  ])
  expect(buttons()).toEqual(["Restart", "Scale", "Actions"])
  await openMenu()
  expect(
    screen.getAllByRole("menuitem").map((item) => item.textContent),
  ).toEqual([
    "Suspend",
    "Show on map",
    "Trace connection…",
    "Copy summary…",
    "Delete",
  ])
  // Draw lines only where the group changes.
  expect(screen.getAllByRole("separator")).toHaveLength(4)
})

it("shows no menu button when there is nothing to put in Actions", () => {
  show([action("Restart", "change", { primary: true })])
  expect(buttons()).toEqual(["Restart"])
})

it("while readonly, disables only the operations that change the cluster, with a reason", async () => {
  const { onSelect } = show(
    [
      action("Restart", "change", { primary: true, changes: true }),
      action("Evict", "change", { changes: true }),
      action("Run locally…", "inspect", { disabled: "No image" }),
      action("Show on map", "move"),
    ],
    true,
  )
  fireEvent.click(screen.getByRole("button", { name: "Restart" }))
  await openMenu()
  const items = screen.getAllByRole("menuitem")
  expect(
    items.map((item) => [item.textContent, item.getAttribute("aria-disabled")]),
  ).toEqual([
    [
      "EvictThis tab is read-only. Switch it to Writable to make changes.",
      "true",
    ],
    ["Show on map", null],
    ["Run locally…No image", "true"],
  ])
  fireEvent.click(items[0])
  expect(onSelect).not.toHaveBeenCalled()
  fireEvent.click(items[1])
  await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1))
})

it("runs the chosen item after returning focus to the button, so that the closing menu does not take back focus moved there", async () => {
  const { onSelect } = show([action("Evict", "change", { changes: true })])
  const trigger = screen.getByRole("button", { name: "Actions" })
  await openMenu()
  const from: (Element | null)[] = []
  const cancel = document.body.appendChild(document.createElement("button"))
  onSelect.mockImplementation(() => {
    from.push(document.activeElement)
    cancel.focus()
  })
  fireEvent.click(screen.getByRole("menuitem", { name: "Evict" }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await act(async () => {})
  expect(from).toEqual([trigger])
  expect(document.activeElement).toBe(cancel)
  cancel.remove()

  // If closed without choosing, return to the button.
  await openMenu()
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
  await waitFor(() => expect(document.activeElement).toBe(trigger))
  expect(onSelect).toHaveBeenCalledTimes(1)
})

it("does not run an item that became disabled during the close animation", async () => {
  const evict = action("Evict", "change")
  const { onSelect, update } = show([evict])
  await openMenu()
  act(() => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Evict" }))
    update([{ ...evict, disabled: "Not found" }])
  })
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  // Also check that it does not move late.
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(onSelect).not.toHaveBeenCalled()
})

it("does not run the previously chosen item when reopened partway through the close animation", async () => {
  // jsdom has no animations, so return one that never ends and stop partway through closing.
  let finish = () => {}
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })
  const had = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "getAnimations",
  )
  Element.prototype.getAnimations = () => [
    { finished, playState: "running", pending: false } as unknown as Animation,
  ]
  try {
    const { onSelect } = show([action("Evict", "change")])
    const trigger = screen.getByRole("button", { name: "Actions" })
    await openMenu()
    fireEvent.click(screen.getByRole("menuitem", { name: "Evict" }))
    await waitFor(() =>
      expect(trigger.getAttribute("aria-expanded")).toBe("false"),
    )
    expect(screen.getByRole("menu")).toBeTruthy()
    fireEvent.click(trigger)
    await waitFor(() =>
      expect(trigger.getAttribute("aria-expanded")).toBe("true"),
    )
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    finish()
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(onSelect).not.toHaveBeenCalled()
  } finally {
    if (had) Object.defineProperty(Element.prototype, "getAnimations", had)
    else Reflect.deleteProperty(Element.prototype, "getAnimations")
  }
})

it("does not place initial focus on a button disabled by readonly", () => {
  const primary = { primary: true, changes: true }
  show([action("Restart", "change", primary)], true)
  const restart = screen.getByRole("button", { name: "Restart" })
  expect(restart.closest("[data-sheet-skip-focus]")).toBeTruthy()
  cleanup()
  show([action("Restart", "change", primary)])
  expect(
    screen
      .getByRole("button", { name: "Restart" })
      .closest("[data-sheet-skip-focus]"),
  ).toBeNull()
})
