import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { TabBar } from "@/adapter/in/components/TabBar"
import {
  ANNOUNCE_MS,
  TAB_GAP,
  TAB_GAP_MIN,
} from "@/adapter/in/components/tab-strip"
import { Tabs } from "@/adapter/in/ui/tabs"
import { GLOW_OVERHANG } from "../tab-outline"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// Text of the element that aria-describedby points to.
function description(element: HTMLElement): string | null {
  const id = element.getAttribute("aria-describedby")
  return id ? (document.getElementById(id)?.textContent ?? null) : null
}

type TabSpec = {
  id: string
  title: string
  readOnly?: boolean
  warning?: string
}

const ABC: TabSpec[] = [
  { id: "a", title: "dev" },
  { id: "b", title: "prod" },
  { id: "c", title: "stg" },
]

interface Calls {
  select: string[]
  close: string[]
  move: [string, number][]
  terminal: string[]
}

// Hook for tests to rewrite the order and selection.
const handle = {
  setTabs: (_tabs: TabSpec[]) => {},
  setActive: (_id: string) => {},
}

// Like App, renders TabBar holding the order and selection in state. Records the operations called.
// Closing removes the tab on the spot, as in App when there is nothing to lose. With ask set to
// true, as when there is something to lose, it does not close but shows the bar and moves focus to
// the bar's button (ConfirmationBar).
function View({
  initial,
  active,
  ask,
  calls,
}: {
  initial: TabSpec[]
  active: string
  ask: boolean
  calls: Calls
}) {
  const [tabs, setTabs] = useState(initial)
  const [activeId, setActive] = useState(active)
  const [asking, setAsking] = useState(false)
  handle.setTabs = setTabs
  handle.setActive = setActive
  return (
    <Tabs value={activeId} onValueChange={setActive}>
      <TabBar
        tabs={tabs}
        activeId={activeId}
        onSelect={(id) => {
          calls.select.push(id)
          setActive(id)
        }}
        onOpen={() => {}}
        os="linux"
        onOpenInTerminal={(id) => calls.terminal.push(id)}
        onClose={(id) => {
          calls.close.push(id)
          if (ask) return setAsking(true)
          setTabs((current) => current.filter((item) => item.id !== id))
          if (id === activeId) {
            const index = tabs.findIndex((item) => item.id === id)
            const rest = tabs.filter((item) => item.id !== id)
            setActive(rest[Math.min(index, rest.length - 1)]?.id ?? "")
          }
        }}
        onMove={(id, to) => {
          calls.move.push([id, to])
          setTabs((current) => {
            const next = current.filter((item) => item.id !== id)
            next.splice(
              to,
              0,
              current.find((item) => item.id === id) as TabSpec,
            )
            return next
          })
        }}
      />
      <button type="button">outside</button>
      {asking && (
        // biome-ignore lint/a11y/noAutofocus: stand-in for ConfirmationBar, which moves focus when the bar appears
        <button type="button" autoFocus>
          Keep open
        </button>
      )}
    </Tabs>
  )
}

function renderBar(
  initial: TabSpec[] = ABC,
  active = initial[0].id,
  ask = false,
) {
  const calls: Calls = { select: [], close: [], move: [], terminal: [] }
  const result = render(
    <View initial={initial} active={active} ask={ask} calls={calls} />,
  )
  const update = (tabs: TabSpec[], activeId?: string) =>
    act(() => {
      handle.setTabs(tabs)
      if (activeId !== undefined) handle.setActive(activeId)
    })
  return { ...result, calls, update }
}

const tab = (name: string) => screen.getByRole("tab", { name })
const closeOf = (name: string) =>
  screen.getByRole("button", { name: `Close ${name}` })
const strip = () =>
  document.querySelector<HTMLElement>(
    '[data-slot="context-menu-trigger"]',
  ) as HTMLElement
const order = () => screen.getAllByRole("tab").map((item) => item.textContent)

const TAB_WIDTH = 100
// jsdom does not compute layout, so pretend tabs of width 100 are laid out horizontally with a gap
// of 4. The close button sits 24px before the tab's right end. The strip's left edge is 0 and its
// width is view.
function stubLayout(view = 1000) {
  // While the menu is open the tabs are aria-hidden, so do not query by role.
  const triggers = () => Array.from(document.querySelectorAll('[role="tab"]'))
  const indexOf = (element: HTMLElement) =>
    triggers().findIndex(
      (item) =>
        item.getAttribute("data-tab-id") ===
        element.getAttribute("data-tab-id"),
    )
  const layoutLeft = (element: HTMLElement) => {
    const left = 4 + indexOf(element) * (TAB_WIDTH + 4)
    return element.hasAttribute("data-tab-close") ? left + TAB_WIDTH - 24 : left
  }
  const isStrip = (element: Element) =>
    element.getAttribute("data-slot") === "context-menu-trigger"
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.hasAttribute("data-tab-id") ? layoutLeft(this) : 0
    },
  )
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      if (this.hasAttribute("data-tab-close")) return 20
      // While the first keyframe of the opening animation applies, the width is 0 (see growing in
      // stubAnimations).
      if (this.hasAttribute("data-growing")) return 0
      return this.hasAttribute("data-tab-id") ? TAB_WIDTH : 0
    },
  )
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return isStrip(this) ? view : 0
    },
  )
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return isStrip(this) ? 4 + triggers().length * (TAB_WIDTH + 4) : 0
    },
  )
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      // The selected tab's surface has the same position and width as the tab it is in.
      const element = (
        this.hasAttribute("data-tab-surface")
          ? this.closest('[role="tab"]')
          : this
      ) as HTMLElement
      let left = 0
      let width = 0
      if (isStrip(element)) width = view
      else if (element.hasAttribute("data-tab-id")) {
        const shift = /translateX\((-?[\d.]+)px\)/.exec(element.style.transform)
        left =
          layoutLeft(element) +
          (shift ? Number(shift[1]) : 0) -
          strip().scrollLeft
        width = element.hasAttribute("data-tab-close") ? 20 : TAB_WIDTH
      }
      return {
        left,
        right: left + width,
        top: 0,
        bottom: 28,
        width,
        height: 28,
        x: left,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect
    },
  )
}

// Center of a tab (strip coordinates).
const centerOf = (index: number) => 4 + index * (TAB_WIDTH + 4) + TAB_WIDTH / 2

const down = (target: HTMLElement, clientX: number, init = {}) =>
  fireEvent.pointerDown(target, {
    button: 0,
    buttons: 1,
    pointerId: 1,
    pointerType: "mouse",
    clientX,
    ...init,
  })
const move = (clientX: number, buttons = 1) =>
  fireEvent.pointerMove(document.body, { pointerId: 1, clientX, buttons })
const up = (clientX: number) =>
  fireEvent.pointerUp(document.body, { pointerId: 1, clientX, buttons: 0 })

it("shows a lock only on tabs given readOnly, and conveys Read-only or Writable in the description without changing the name", () => {
  renderBar([
    { id: "a", title: "dev", readOnly: true },
    { id: "b", title: "prod", readOnly: false },
    { id: "c", title: "New Tab" },
  ])

  const dev = tab("dev")
  expect(dev.textContent).toBe("dev")
  expect(dev.querySelector('svg[data-icon="lock"]')).not.toBeNull()
  expect(description(dev)).toBe("Read-only")

  const prod = tab("prod")
  expect(prod.textContent).toBe("prod")
  expect(prod.querySelector('svg[data-icon="lock"]')).toBeNull()
  expect(prod.querySelector("svg")).not.toBeNull()
  expect(description(prod)).toBe("Writable")

  // Tabs such as the cluster picker show neither lock nor description.
  const picker = tab("New Tab")
  expect(picker.querySelector("svg")).toBeNull()
  expect(picker.hasAttribute("aria-describedby")).toBe(false)

  // The tablist's children remain tabs only.
  const list = screen.getByRole("tablist")
  expect(
    Array.from(list.children).map((child) => child.getAttribute("role")),
  ).toEqual(["tab", "tab", "tab"])
})

it("shows a warning mark only on tabs given warning, and conveys it in the description after readonly without changing the name", () => {
  renderBar([
    { id: "a", title: "dev", readOnly: true, warning: "credentials rejected" },
    { id: "b", title: "prod", readOnly: false },
  ])

  const dev = tab("dev")
  expect(dev.textContent).toBe("dev")
  expect(dev.querySelectorAll("svg")).toHaveLength(2)
  expect(description(dev)).toBe("Read-only, credentials rejected")

  const prod = tab("prod")
  expect(prod.querySelectorAll("svg")).toHaveLength(1)
  expect(description(prod)).toBe("Writable")
})

it("links descriptions by tab ID, so they point to the same tab after reordering and re-rendering", () => {
  const tabs = [
    { id: "a", title: "dev", readOnly: true },
    { id: "b", title: "prod", readOnly: false },
  ]
  const { update } = renderBar(tabs)

  update([tabs[1], tabs[0]])

  expect(order()).toEqual(["prod", "dev"])
  expect(description(tab("dev"))).toBe("Read-only")
  expect(description(tab("prod"))).toBe("Writable")
})

it("shows the surface with outline and fading edges only on the selected tab", () => {
  const { update } = renderBar(ABC, "b")
  const shown = () =>
    order().filter(
      (name) =>
        !tab(name as string)
          .querySelector("[data-tab-surface]")
          ?.className.split(" ")
          .includes("opacity-0"),
    )
  expect(shown()).toEqual(["prod"])
  for (const name of order())
    expect(
      tab(name as string).querySelectorAll('[data-surface^="fade-"]'),
    ).toHaveLength(2)

  // Changing the selected tab also moves the surface.
  update(ABC, "c")
  expect(shown()).toEqual(["stg"])
})

it("makes the strip's right margin at least as wide as what the line continuing outside the selected tab and the light dot stopping at its tip stick out (so that the strip does not overflow and shift only when the last tab is selected)", () => {
  renderBar(ABC, "c")
  // One Tailwind scale step is 4px.
  const size = (className: string, pattern: RegExp) =>
    Number(className.match(pattern)?.[1]) * 4
  const overhang = Math.max(
    ...Array.from(
      tab("stg").querySelectorAll('[data-surface^="fade-"]'),
      (span) => size(span.className, /(?:^| )-right-([\d.]+)(?: |$)/) || 0,
    ),
  )
  expect(overhang).toBeGreaterThan(0)
  expect(
    size(strip().className, /(?:^| )pr-(\d+)(?: |$)/),
  ).toBeGreaterThanOrEqual(Math.max(overhang, GLOW_OVERHANG))
})

it("places gaps only between tabs, which shrink before the tabs", () => {
  renderBar()
  const gaps = Array.from(
    document.querySelectorAll<HTMLElement>("[data-tab-gap]"),
  )
  expect(gaps).toHaveLength(ABC.length - 1)
  gaps.forEach((gap, index) => {
    // Right of the left tab's close button (3i + 1), left of the next tab (3i + 3).
    expect(gap.style.order).toBe(String(index * 3 + 2))
    expect(gap.style.width).toBe(`${TAB_GAP}px`)
    expect(gap.style.minWidth).toBe(`${TAB_GAP_MIN}px`)
    expect(Number(gap.style.flexShrink)).toBeGreaterThan(1000)
  })
})

it("leaves no transition-all in the classes of tabs and close buttons (the follow and landing motion would lose to CSS transitions)", () => {
  renderBar()

  for (const element of [tab("dev"), closeOf("dev")]) {
    expect(element.className.split(" ")).not.toContain("transition-all")
    expect(element.className).toContain(
      "transition-[color,background-color,border-color,box-shadow]",
    )
  }
})

it("the tab × and New Tab do not override the ghost hover background", () => {
  renderBar()

  for (const button of [
    closeOf("dev"),
    screen.getByRole("button", { name: "New Tab" }),
  ]) {
    expect(button.className.split(" ")).toContain("hover:bg-hover")
  }
})

it("close buttons are not Tab key stops and keep the name Close {heading}. Only the selected tab's close button has data-active", () => {
  renderBar()

  expect(closeOf("dev").tabIndex).toBe(-1)
  expect(closeOf("dev").hasAttribute("data-active")).toBe(true)
  expect(closeOf("prod").hasAttribute("data-active")).toBe(false)
  expect(closeOf("prod").getAttribute("aria-hidden")).toBeNull()
})

it("closes with Delete on a focused tab. Not with Backspace, held-down keys, or modifier keys", () => {
  const { calls } = renderBar()

  fireEvent.keyDown(tab("prod"), { key: "Backspace" })
  fireEvent.keyDown(tab("prod"), { key: "Delete", repeat: true })
  fireEvent.keyDown(tab("prod"), { key: "Delete", metaKey: true })
  expect(calls.close).toEqual([])

  expect(tab("prod").getAttribute("aria-keyshortcuts")).toBe("Delete")
  fireEvent.keyDown(tab("prod"), { key: "Delete" })
  expect(calls.close).toEqual(["b"])
})

it("closes when the middle button is pressed and released over the same tab. Not when released over another tab or outside the strip", () => {
  const { calls } = renderBar()

  fireEvent.mouseDown(tab("prod"), { button: 1 })
  fireEvent.mouseUp(tab("stg"), { button: 1 })
  fireEvent.mouseDown(tab("prod"), { button: 1 })
  fireEvent.mouseUp(screen.getByRole("button", { name: "outside" }), {
    button: 1,
  })
  expect(calls.close).toEqual([])

  const press = fireEvent.mouseDown(tab("prod"), { button: 1 })
  // Do not start Windows middle-button autoscroll.
  expect(press).toBe(false)
  fireEvent.mouseUp(tab("prod").querySelector("span") as HTMLElement, {
    button: 1,
  })
  expect(screen.queryByRole("tab", { name: "prod" })).toBeNull()
  expect(calls.close).toEqual(["b"])

  // Same over the close button.
  fireEvent.mouseDown(closeOf("stg"), { button: 1 })
  fireEvent.mouseUp(closeOf("stg"), { button: 1 })
  expect(calls.close).toEqual(["b", "c"])
})

it("selects the tab at press time. Releasing without moving 4px horizontally does not reorder", () => {
  stubLayout()
  const { calls } = renderBar()

  down(tab("prod"), centerOf(1))
  expect(calls.select).toEqual(["b"])
  expect(tab("prod").getAttribute("aria-selected")).toBe("true")
  move(centerOf(1) + 3)
  expect(strip().hasAttribute("data-dragging")).toBe(false)
  up(centerOf(1) + 3)

  expect(calls.move).toEqual([])
  expect(order()).toEqual(["dev", "prod", "stg"])
})

it("grabbing and releasing past the neighbor's center calls onMove only once. Marks only while grabbed, and removes it on drop", () => {
  stubLayout()
  const { calls } = renderBar()
  const start = centerOf(0)

  down(tab("dev"), start)
  move(start + 20)
  expect(strip().hasAttribute("data-dragging")).toBe(true)
  for (const element of [tab("dev"), closeOf("dev")]) {
    expect(element.hasAttribute("data-lifted")).toBe(true)
    expect(element.style.transform).toBe("translateX(20px)")
  }
  for (const element of [tab("prod"), closeOf("prod"), tab("stg")])
    expect(element.hasAttribute("data-shifting")).toBe(true)
  // The neighbor does not move until its center is passed.
  expect(tab("prod").style.transform).toBe("")

  move(start + 120)
  // The neighbor makes way to the left by the grabbed tab's width plus the gap.
  expect(tab("prod").style.transform).toBe("translateX(-104px)")
  expect(closeOf("prod").style.transform).toBe("translateX(-104px)")
  expect(tab("stg").style.transform).toBe("")
  up(start + 120)

  expect(calls.move).toEqual([["a", 1]])
  expect(order()).toEqual(["prod", "dev", "stg"])
  expect(strip().hasAttribute("data-dragging")).toBe(false)
  for (const element of document.querySelectorAll("[data-tab-id]")) {
    expect(element.hasAttribute("data-lifted")).toBe(false)
    expect(element.hasAttribute("data-shifting")).toBe(false)
    expect((element as HTMLElement).style.transform).toBe("")
  }
})

it("a grabbed tab does not move beyond the ends of the strip, and dropping at an end moves it to that end", () => {
  stubLayout()
  const { calls } = renderBar()

  down(tab("dev"), centerOf(0))
  move(centerOf(0) + 2000)
  expect(tab("dev").style.transform).toBe(
    `translateX(${2 * (TAB_WIDTH + 4)}px)`,
  )
  up(centerOf(0) + 2000)

  expect(calls.move).toEqual([["a", 2]])
})

it("Escape and pointercancel restore without reordering, and Escape is not passed to other Escape receivers", () => {
  stubLayout()
  const { calls } = renderBar()
  const reached = vi.fn()
  document.addEventListener("keydown", reached)

  down(tab("dev"), centerOf(0))
  move(centerOf(0) + 120)
  const pressed = fireEvent.keyDown(document.body, { key: "Escape" })
  expect(pressed).toBe(false)
  expect(reached).not.toHaveBeenCalled()
  expect(strip().hasAttribute("data-dragging")).toBe(false)
  expect(tab("dev").style.transform).toBe("")
  expect(tab("prod").style.transform).toBe("")
  // Nothing happens on move and up after cancel.
  move(centerOf(0) + 200)
  up(centerOf(0) + 200)

  down(tab("dev"), centerOf(0))
  move(centerOf(0) + 120)
  fireEvent.pointerCancel(document.body, { pointerId: 1 })
  expect(tab("dev").style.transform).toBe("")

  expect(calls.move).toEqual([])
  document.removeEventListener("keydown", reached)
})

it("if a move arrives with the primary button released, assumes pointerup did not arrive and drops at that position", () => {
  stubLayout()
  const { calls } = renderBar()

  down(tab("dev"), centerOf(0))
  move(centerOf(0) + 120)
  move(centerOf(0) + 120, 0)

  expect(calls.move).toEqual([["a", 1]])
  expect(strip().hasAttribute("data-dragging")).toBe(false)
})

it("does not grab with touch, a non-primary button, modifier keys, or a single tab", () => {
  stubLayout()
  const { calls } = renderBar()
  const tryDrag = (init: object) => {
    down(tab("dev"), centerOf(0), init)
    move(centerOf(0) + 120)
    const dragging = strip().hasAttribute("data-dragging")
    up(centerOf(0) + 120)
    return dragging
  }

  expect(tryDrag({ pointerType: "touch" })).toBe(false)
  expect(tryDrag({ button: 2 })).toBe(false)
  expect(tryDrag({ shiftKey: true })).toBe(false)
  expect(tryDrag({ metaKey: true })).toBe(false)
  expect(calls.move).toEqual([])
  cleanup()

  stubLayout()
  const single = renderBar([ABC[0]])
  down(tab("dev"), centerOf(0))
  move(centerOf(0) + 120)
  expect(strip().hasAttribute("data-dragging")).toBe(false)
  up(centerOf(0) + 120)
  expect(single.calls.move).toEqual([])
})

it("ends the drag without motion if the tab order changes while grabbed. Canceling with Escape slides it back", () => {
  stubLayout()
  const animations = stubAnimations()
  try {
    const { calls, update } = renderBar()
    const slides = () =>
      animations.filter((item) =>
        String(item.keyframes[0]?.transform ?? "").startsWith("translateX"),
      )

    down(tab("dev"), centerOf(0))
    move(centerOf(0) + 120)
    update([ABC[0], ABC[1]])

    expect(strip().hasAttribute("data-dragging")).toBe(false)
    expect(tab("dev").style.transform).toBe("")
    expect(slides()).toHaveLength(0)
    up(centerOf(0) + 120)
    expect(calls.move).toEqual([])

    // Control: on Escape, the grabbed tab slides from its visual position back to its original
    // place.
    down(tab("dev"), centerOf(0))
    move(centerOf(0) + 120)
    fireEvent.keyDown(document.body, { key: "Escape" })
    expect(slides().map((item) => item.element)).toContain(tab("dev"))
  } finally {
    unstubAnimations()
  }
})

it("Move Tab Right in the context menu selects the tab and then moves it right. Move cannot be pressed at the end", async () => {
  const { calls } = renderBar()

  fireEvent.contextMenu(tab("prod"))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Move Tab Right" }),
  )

  expect(calls.select).toEqual(["b"])
  expect(calls.move).toEqual([["b", 2]])
  expect(order()).toEqual(["dev", "stg", "prod"])

  fireEvent.contextMenu(tab("prod"))
  const right = await screen.findByRole("menuitem", { name: "Move Tab Right" })
  expect(right.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(screen.getByRole("menuitem", { name: "Move Tab Left" }))
  expect(calls.move).toEqual([
    ["b", 2],
    ["b", 1],
  ])
})

it("closes with Close Tab in the context menu. No menu outside tabs or on right-click while grabbing", async () => {
  stubLayout()
  const { calls } = renderBar()

  fireEvent.contextMenu(strip())
  down(tab("dev"), centerOf(0))
  move(centerOf(0) + 20)
  fireEvent.contextMenu(tab("prod"))
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(screen.queryByRole("menuitem")).toBeNull()
  up(centerOf(0) + 20)

  fireEvent.contextMenu(tab("stg"))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Close Tab" }))
  expect(calls.close).toEqual(["c"])
})

it("when closed from the context menu while a tab has focus, focus after the menu closes is on the tab at the same position", async () => {
  renderBar()
  tab("prod").focus()

  fireEvent.contextMenu(tab("prod"))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Close Tab" }))

  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(tab("stg")))
})

it("if focus moved to the bar asking before closing from the context menu, does not steal focus after the menu closes", async () => {
  renderBar(ABC, "a", true)
  tab("prod").focus()

  fireEvent.contextMenu(tab("prod"))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Close Tab" }))

  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Keep open" }),
  )
})

it("when the context menu is used while focus is outside the strip, focus returns to the original element after closing", async () => {
  renderBar()
  const outside = screen.getByRole("button", { name: "outside" })
  outside.focus()

  fireEvent.contextMenu(tab("prod"))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Move Tab Right" }),
  )

  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(outside))
})

it("announces the selected tab's position ANNOUNCE_MS after reordering. When moved repeatedly, reads only the last position", () => {
  vi.useFakeTimers()
  const { update } = renderBar()
  const status = screen.getByRole("status")

  update([ABC[1], ABC[0], ABC[2]])
  act(() => vi.advanceTimersByTime(ANNOUNCE_MS - 1))
  update([ABC[1], ABC[2], ABC[0]])
  act(() => vi.advanceTimersByTime(ANNOUNCE_MS - 1))
  expect(status.textContent).toBe("")
  act(() => vi.advanceTimersByTime(1))

  expect(status.textContent).toBe("Moved dev to position 3 of 3.")
})

it("scrolls the strip when reordering takes the selected tab out of view. Does not move at press time, only on release without grabbing", () => {
  stubLayout(200)
  const scrollTo = vi.fn()
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: scrollTo,
  })
  try {
    const { update } = renderBar()
    scrollTo.mockClear()

    update([ABC[1], ABC[2], ABC[0]])
    expect(scrollTo).toHaveBeenCalledWith({
      left: 4 + 2 * (TAB_WIDTH + 4) + TAB_WIDTH + 24 - 200,
      behavior: "auto",
    })

    scrollTo.mockClear()
    down(tab("stg"), centerOf(1))
    // Even when selected on press, do not scroll until release (the grab start position would
    // shift).
    update([ABC[1], ABC[2], ABC[0]], "c")
    expect(scrollTo).not.toHaveBeenCalled()
    up(centerOf(1))
    expect(scrollTo).toHaveBeenCalledTimes(1)
  } finally {
    // jsdom elements have no scrollTo. Do not leave it for other tests.
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo
  }
})

it("moves focus to the tab at the same position when the focused tab is closed, and to the new tab when the last one is replaced", () => {
  const { update } = renderBar()
  tab("prod").focus()

  update([ABC[0], ABC[2]], "c")
  expect(document.activeElement).toBe(tab("stg"))

  tab("stg").focus()
  update([ABC[0]], "a")
  expect(document.activeElement).toBe(tab("dev"))

  update([{ id: "d", title: "New Tab" }], "d")
  expect(document.activeElement).toBe(tab("New Tab"))
})

it("does not steal focus if it is on another element at close time, and leaves it on body if on body", () => {
  const { update } = renderBar()
  const outside = screen.getByRole("button", { name: "outside" })

  outside.focus()
  update([ABC[0], ABC[1]])
  expect(document.activeElement).toBe(outside)

  outside.blur()
  update([ABC[0]])
  expect(document.activeElement).toBe(document.body)
})

it("when closed with middle click, does not move focus that was on the closed tab to another tab (closed by mouse only)", () => {
  renderBar()
  // Focus is on the tab being closed (or its content).
  tab("prod").focus()

  fireEvent.mouseDown(tab("prod"), { button: 1 })
  fireEvent.mouseUp(tab("prod"), { button: 1 })

  expect(screen.queryByRole("tab", { name: "prod" })).toBeNull()
  expect(document.activeElement).toBe(document.body)

  // When closed by keyboard, move to the tab at the same position (no pointer mark remains).
  tab("stg").focus()
  fireEvent.keyDown(tab("stg"), { key: "Delete" })
  expect(document.activeElement).toBe(tab("dev"))
})

it("does not move to a tab when closed by pointer on the close button, and moves to the tab at the same position when pressed by assistive technology", () => {
  renderBar()

  // On Linux and Windows, a button pressed with the mouse receives focus. The click detail is the
  // number of presses.
  closeOf("prod").focus()
  fireEvent.click(closeOf("prod"), { detail: 1 })
  expect(screen.queryByRole("tab", { name: "prod" })).toBeNull()
  expect(document.activeElement).toBe(document.body)

  // When pressed by assistive technology or keyboard, detail is 0.
  closeOf("dev").focus()
  fireEvent.click(closeOf("dev"), { detail: 0 })
  expect(screen.queryByRole("tab", { name: "dev" })).toBeNull()
  expect(document.activeElement).toBe(tab("stg"))
})

it("reordering a focused tab keeps focus on the same tab", () => {
  const { update } = renderBar()
  tab("dev").focus()

  update([ABC[1], ABC[2], ABC[0]])

  expect(order()).toEqual(["prod", "stg", "dev"])
  expect(document.activeElement).toBe(tab("dev"))
})

// Make an environment where animation is possible (WAAPI exists and reduced motion is not set).
// Created animations keep running until finished.
function stubAnimations() {
  vi.stubGlobal("matchMedia", () => ({ matches: false }))
  const animations: {
    element: Element
    keyframes: Keyframe[]
    finish: () => void
    cancel: () => void
  }[] = []
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value(this: Element, keyframes: Keyframe[]) {
      let resolve = () => {}
      let reject = (_reason: unknown) => {}
      const finished = new Promise<void>((done, fail) => {
        resolve = done
        reject = fail
      })
      finished.catch(() => {})
      // The first keyframe of the opening animation sets the width to 0. While it applies,
      // stubLayout answers 0 for the width.
      const growing = keyframes[0]?.maxWidth === "0px"
      if (growing) this.setAttribute("data-growing", "")
      const settle = () => this.removeAttribute("data-growing")
      const animation = {
        element: this,
        keyframes,
        finished,
        finish: () => {
          settle()
          resolve()
        },
        cancel: () => {
          settle()
          reject(new Error("cancelled"))
        },
      }
      animations.push(animation)
      return animation
    },
  })
  return animations
}

const unstubAnimations = () =>
  delete (Element.prototype as { animate?: unknown }).animate

// Answers the selected tab surface position from the number of the tab it is in (jsdom does not
// compute layout).
function stubSurface(left: (tab: HTMLElement) => number) {
  const original = Element.prototype.getBoundingClientRect
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const owner = this.hasAttribute("data-tab-surface")
        ? this.closest<HTMLElement>('[role="tab"]')
        : null
      return owner
        ? new DOMRect(left(owner), 0, TAB_WIDTH, 32)
        : original.call(this)
    },
  )
}
const surfaceOf = (name: string) =>
  tab(name).querySelector<HTMLElement>("[data-tab-surface]") as HTMLElement
// The flowing line svg, and a mechanism to advance rendering frames (requestAnimationFrame) by
// hand.
const flowSvg = () =>
  document.querySelector<SVGSVGElement>("[data-tab-flow]") as SVGSVGElement
const flowing = () => !["", "0px"].includes(flowSvg().style.width)
function stubFrames() {
  let now = 0
  let next = 1
  const queue = new Map<number, FrameRequestCallback>()
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    next += 1
    queue.set(next, run)
    return next
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => queue.delete(id))
  return (frames: number, ms = 16) => {
    for (let frame = 0; frame < frames; frame += 1) {
      now += ms
      const current = [...queue.values()]
      queue.clear()
      for (const run of current) run(now)
    }
  }
}
const outlineOpacity = (id: string) =>
  Number(
    flowSvg()
      .querySelector(`[data-outline="${id}"]`)
      ?.getAttribute("stroke-opacity"),
  )
const part = (name: string, kind: string) =>
  surfaceOf(name).querySelector(`[data-surface="${kind}"]`) as HTMLElement

it("when the selected tab changes, flows the line from the previous tab's outline and hides the resting line until it finishes. Leaves no trace afterwards", () => {
  stubAnimations()
  const tick = stubFrames()
  stubLayout()
  try {
    const { update } = renderBar()
    // Nothing flows on first render.
    expect(flowing()).toBe(false)

    update(ABC, "c")
    expect(flowing()).toBe(true)
    for (const name of ["dev", "stg"]) {
      expect(part(name, "line").style.opacity).toBe("0")
      expect(surfaceOf(name).style.opacity).toBe("1")
    }
    // Does not touch prod, which is only passed over.
    expect(surfaceOf("prod").style.opacity).toBe("")
    // The gray outline is drawn before the line arrives.
    expect(outlineOpacity("c")).toBe(1)
    expect(outlineOpacity("b")).toBe(0)
    // The background switches in place.
    expect(part("dev", "fill").style.opacity).toBe("1")
    expect(part("stg", "fill").style.opacity).toBe("0")
    const dash = () =>
      flowSvg().querySelector("[data-flow]")?.getAttribute("stroke-dasharray")
    const first = dash()
    tick(10)
    expect(dash()).not.toBe(first)
    // While moving, a glow lights up on the line.
    const glow = () =>
      Math.max(
        ...Array.from(
          document.querySelectorAll("[data-tab-glow] path"),
          (path) => Number(path.getAttribute("stroke-opacity")),
        ),
      )
    expect(glow()).toBeGreaterThan(0.5)
    const incoming = Number(part("stg", "fill").style.opacity)
    expect(incoming).toBeGreaterThan(0)
    expect(incoming).toBeLessThan(1)
    expect(Number(part("dev", "fill").style.opacity)).toBeCloseTo(1 - incoming)

    // On arrival the line returns to the resting line, leaving only the afterglow, so that the
    // frame color change is visible during the afterglow too.
    const glowWidth = () =>
      document.querySelector<SVGSVGElement>("[data-tab-glow]")?.style.width
    const cleared = () =>
      (order() as string[]).every((name) =>
        [
          surfaceOf(name),
          ...surfaceOf(name).querySelectorAll<HTMLElement>("[data-surface]"),
        ].every((element) => element.style.opacity === ""),
      )
    tick(30)
    expect(flowing()).toBe(false)
    expect(cleared()).toBe(true)
    expect(glowWidth()).not.toBe("0px")
    expect(glow()).toBeGreaterThan(0.1)

    tick(90)
    expect(glowWidth()).toBe("0px")
    expect(cleared()).toBe(true)
  } finally {
    unstubAnimations()
  }
})

it("even if frames drop, makes the motion wait instead of skipping it", () => {
  stubAnimations()
  const tick = stubFrames()
  stubLayout()
  try {
    const { update } = renderBar()
    update(ABC, "b")
    tick(2)
    // Even if one frame takes 1 second, the flow does not finish.
    tick(1, 1000)
    expect(flowing()).toBe(true)
  } finally {
    unstubAnimations()
  }
})

it("selecting another tab mid-flow changes direction from the rest of the visible line. Grabbing a tab stops it", () => {
  stubAnimations()
  const tick = stubFrames()
  stubLayout()
  try {
    const { update } = renderBar()
    update(ABC, "b")
    tick(14)
    update(ABC, "c")
    // The line still covers the previous tab (dev) too.
    expect(surfaceOf("dev").style.opacity).toBe("1")
    expect(surfaceOf("prod").style.opacity).toBe("1")
    expect(flowing()).toBe(true)

    down(tab("stg"), centerOf(2))
    move(centerOf(2) - 20)
    expect(flowing()).toBe(false)
    expect(surfaceOf("dev").style.opacity).toBe("")
    up(centerOf(2) - 20)
  } finally {
    unstubAnimations()
  }
})

it("when the selected tab is closed and the neighbor closes the gap, does not flow the line and keeps the surface in place (it moves only once after the ghost pushes the tabs apart)", () => {
  const animations = stubAnimations()
  // While the ghost exists, stg is one tab to the right.
  stubSurface(
    (owner) =>
      1000 *
      (order().indexOf(owner.textContent) +
        (document.querySelector("[data-ghost]") ? 1 : 0)),
  )
  try {
    const { update } = renderBar(ABC, "b")

    update([ABC[0], ABC[2]], "c")

    const slides = animations.filter(
      (item) => item.element === surfaceOf("stg"),
    )
    expect(slides).toHaveLength(1)
    // The surface starts from the closed prod's position (1000). stg is to the right of the ghost
    // (2000).
    expect(slides[0].keyframes[0]).toEqual({ left: "-1001px", right: "999px" })
    expect(flowing()).toBe(false)
  } finally {
    unstubAnimations()
  }
})

it("does not flow the line with reduced motion", () => {
  const animations = stubAnimations()
  vi.stubGlobal("matchMedia", () => ({ matches: true }))
  stubSurface((owner) => 1000 * order().indexOf(owner.textContent))
  try {
    const { update } = renderBar()
    update(ABC, "c")
    expect(animations).toHaveLength(0)
    expect(flowing()).toBe(false)
  } finally {
    unstubAnimations()
  }
})

it("on close, draws a ghost without a role, shrinks it, and removes it when done. Not counted in the number of tabs", async () => {
  const animations = stubAnimations()
  try {
    const { update } = renderBar()

    update([ABC[0], ABC[2]])

    const ghost = document.querySelector<HTMLElement>("[data-ghost]")
    expect(ghost?.textContent).toBe("prod")
    expect(ghost?.getAttribute("aria-hidden")).toBe("true")
    expect(ghost?.hasAttribute("inert")).toBe(true)
    expect(ghost?.getAttribute("role")).toBeNull()
    expect(screen.getAllByRole("tab")).toHaveLength(2)
    // The gap to the right tab is held on the right of the ghost (0 without stubLayout).
    expect(ghost?.style.marginRight).toBe("0px")
    expect(ghost?.style.marginLeft).toBe("")
    // Placed just before the remaining right tab (stg).
    expect(ghost?.style.order).toBe(String(3 * 1 - 1))
    const shrink = animations.find((item) => item.element === ghost)
    // The width includes padding and border, so unless those are also 0, it jumps by that amount
    // when removed.
    expect(shrink?.keyframes[shrink.keyframes.length - 1]).toMatchObject({
      width: "0px",
      paddingLeft: "0px",
      paddingRight: "0px",
      borderLeftWidth: "0px",
      borderRightWidth: "0px",
    })

    await act(async () => shrink?.finish())
    expect(document.querySelector("[data-ghost]")).toBeNull()
  } finally {
    unstubAnimations()
  }
})

it("disables the close button of an opened tab while it expands, and enables it again once it finishes or stops", async () => {
  const animations = stubAnimations()
  try {
    const { update } = renderBar()

    update([...ABC, { id: "d", title: "qa" }], "d")
    const close = closeOf("qa")
    expect(close.style.pointerEvents).toBe("none")
    const grow = animations.find((item) => item.element === tab("qa"))
    expect(grow?.keyframes[0]).toMatchObject({ maxWidth: "0px" })
    await act(async () => grow?.finish())
    expect(close.style.pointerEvents).toBe("")

    update([...ABC, { id: "d", title: "qa" }, { id: "e", title: "ops" }], "e")
    expect(closeOf("ops").style.pointerEvents).toBe("none")
    await act(async () =>
      animations.find((item) => item.element === tab("ops"))?.cancel(),
    )
    expect(closeOf("ops").style.pointerEvents).toBe("")
  } finally {
    unstubAnimations()
  }
})

it("with reduced motion, creates no ghost and adds no opening animation", () => {
  const animations = stubAnimations()
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
  }))
  try {
    const { update } = renderBar()

    update([ABC[0], ABC[2]])
    update([ABC[0], ABC[2], { id: "d", title: "qa" }], "d")

    expect(document.querySelector("[data-ghost]")).toBeNull()
    expect(animations).toHaveLength(0)
  } finally {
    unstubAnimations()
  }
})

it("closing right after opening shrinks the ghost from the opened tab's width (the initial width 0 of the opening animation is not remembered)", async () => {
  stubLayout()
  const animations = stubAnimations()
  try {
    const { update } = renderBar()
    update([...ABC, { id: "d", title: "qa" }], "d")
    // Close while the opening animation is running (while the width is 0).
    expect(tab("qa").hasAttribute("data-growing")).toBe(true)
    update(ABC, "c")

    const ghost = document.querySelector<HTMLElement>("[data-ghost]")
    expect(ghost?.style.width).toBe(`${TAB_WIDTH}px`)
    const shrink = animations.find((item) => item.element === ghost)
    expect(shrink?.keyframes[0]).toMatchObject({ width: `${TAB_WIDTH}px` })
  } finally {
    unstubAnimations()
  }
})

it("closing successively from right to left keeps the ghosts ordered by closed position", () => {
  stubAnimations()
  try {
    const { update } = renderBar()

    update([ABC[0], ABC[1]])
    update([ABC[0]])

    // The ghost of stg closed first and that of prod closed later have the same order, so DOM order
    // is the visual order.
    const ghosts = Array.from(document.querySelectorAll("[data-ghost]"))
    expect(ghosts.map((ghost) => ghost.textContent)).toEqual(["prod", "stg"])
    expect(
      new Set(ghosts.map((ghost) => (ghost as HTMLElement).style.order)).size,
    ).toBe(1)
  } finally {
    unstubAnimations()
  }
})
