import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { ClusterMark } from "@/adapter/in/components/ClusterMark"
import type { Mark } from "@/adapter/in/components/cluster-mark"
import { keyLabel, keyText } from "@/adapter/in/components/key-text"
import {
  type Bump,
  carriedVelocity,
  carryWindow,
  dotLight,
  type FlowPose,
  flowDuration,
  flowPose,
  frameStep,
  GLOW_DOTS,
  GLOW_END,
  GLOW_OVERHANG,
  GLOW_STEPS,
  type Glow,
  layerOpacity,
  NO_GLOW,
  nextGlow,
  OUTLINE_LAYERS,
  type OutlineTrack,
  OVERHANG,
  outlineTrack,
  paintDots,
  paintGlow,
  paintOutline,
  restingWindow,
  type TabTone,
  tabOutline,
  toneAt,
  touchedBumps,
} from "@/adapter/in/components/tab-outline"
import {
  ANNOUNCE_MS,
  clampLeft,
  DRAG_THRESHOLD,
  dropIndex,
  EASE_OUT,
  edgeScrollSpeed,
  gapOf,
  ghostInsertIndex,
  ghostOrder,
  MOVE_MS,
  revealScrollLeft,
  type Slot,
  shiftFor,
  TAB_GAP,
  TAB_GAP_MIN,
  type TabChange,
  tabChange,
} from "@/adapter/in/components/tab-strip"
import { Button } from "@/adapter/in/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/adapter/in/ui/context-menu"
import {
  CloseIcon,
  LockIcon,
  LockOpenIcon,
  PlusIcon,
  WarningIcon,
} from "@/adapter/in/ui/icons"
import { TabsList, TabsTrigger } from "@/adapter/in/ui/tabs"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import { type KeyId, type KeyOs, matchesKey } from "@/domain/keys"
import { plural } from "@/domain/plural"

// Number of unseen notices. Announcement is handled by the tab's description sentence.
function UnseenCount({ count }: { count: number }) {
  return (
    <span
      aria-hidden="true"
      className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular-nums"
    >
      {count > 99 ? "99+" : count}
    </span>
  )
}

interface TabBarTab {
  id: string
  // Heading. fullTitle is the full text when the heading is shortened (shown on hover).
  title: string
  fullTitle?: string
  // readonly of a connected cluster tab. Only tabs given this show a lock on the heading.
  readOnly?: boolean
  // Mark set on the connection target.
  mark?: Mark | null
  // State name including the writable scope (Writable in team-a). Added to the heading's
  // description. If absent, decided from readOnly.
  access?: string
  // Something the user should notice about that tab (credentials were rejected, and so on). Only
  // tabs given this show a warning mark on the heading.
  warning?: string
  // Number of unseen notices. Not shown if 0.
  unseen?: number
  // While a question about closing, making readonly, and so on is being asked about this tab. The
  // frame color indicates the target.
  asking?: boolean
  // Why an external terminal cannot be opened. null or omitted if it can.
  terminalBlocked?: string | null
}

interface TabBarProps {
  tabs: TabBarTab[]
  // ID of the selected tab.
  activeId: string
  // Selects a tab (at the time of pressing in a drag, before moving from the context menu).
  onSelect: (id: string) => void
  onOpen: () => void
  // Closes (×, middle click, Delete, context menu). The caller asks whether it may be closed.
  onClose: (id: string) => void
  // Moves a tab to the to-th position in the order (drag, context menu). to is the position in the
  // order after the move.
  onMove: (id: string, to: number) => void
  // Opens an external terminal aimed at that tab's connection target.
  onOpenInTerminal: (id: string) => void
  // Decides how to write the keys added to menus and tooltips.
  os: KeyOs | null
  // Component placed at the right end (such as the button that opens Global Settings).
  children?: ReactNode
}

// Label and name of a marked tab. When narrow, shrink starting from the name, but keep enough width
// to tell which tab it is, and shrink the label for the shortfall.
const TAB_MARK = "max-w-20 min-w-8"
const MARKED_TITLE = "min-w-10 shrink-[9999] truncate"

// Color transitions and dragging appearance of a tab's trigger and close button. Overrides the
// transition-all of ui/tabs and ui/button (if left, the follow and landing motion would lose to CSS
// transitions). The transform transition for making way applies only while the drag handling has
// set data-shifting on tabs that are not grabbed. While dragging, no tab receives the pointer and
// the hit target is the strip without title (no tooltips).
const PAIR_MOTION =
  "transition-[color,background-color,border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none data-lifted:pointer-events-none data-shifting:pointer-events-none data-shifting:motion-safe:transition-[color,background-color,border-color,box-shadow,transform]"

// Surface of the selected tab. Layers the outline and background (LINE, EDGE_FADE) with the
// background used while the line flows (FILL), placed under the tab text. Placed on every tab,
// showing only the selected tab's, because the previous tab keeps its background while the line
// flows. It is not the tab's own background and border, so that only the line flows to the next tab
// and the text does not move. z-index is negative within the strip (isolate), so it does not hide
// other tabs' text while moving. Sized to the tab's border-box, covering the line under the bar
// with the background. It does not receive the pointer.
const SURFACE =
  "pointer-events-none absolute -inset-x-px -top-px bottom-0 -z-10 rounded-t-md"

// Background without lines, shown only while the line is flowing. While at rest, LINE draws line
// and background together (keeping both stacked would paint corner and curve edges twice and blur
// them). The outside of the curves at the base is painted with the shadow of quarter circles (the
// same 8px radius as the top corners) placed outside the bottom left and right corners.
const FILL =
  "absolute inset-0 rounded-[inherit] bg-background opacity-0 before:absolute before:bottom-0 before:-left-[7px] before:size-2 before:rounded-br-[0.5rem] before:shadow-[2px_2px_0_2px_var(--background)] after:absolute after:-right-[7px] after:bottom-0 after:size-2 after:rounded-bl-[0.5rem] after:shadow-[-2px_2px_0_2px_var(--background)]"
// Number of lines drawing the rest of the seam bases. Only both sides of the seams near both ends
// of the flowing line (up to 2) are visible.
const OUTLINE_FEET = 4

// Color of the selected tab's outline. Darker than the line below (--border), so that when
// switching it is seen crawling over the gray line.
const LINE_COLOR = "border-input"

// Outline and the background inside it. The line is the top, left, and right borders, plus curves
// spreading outward at the base. The curves inherit the border color and connect to the line under
// the bar. The outside of the curves is painted with a shadow in the content background color.
// Pseudo-elements are measured from 1px inside the border-box, so the curve's vertical end overlaps
// the left and right borders. If the line shape changes, also fix tab-outline.ts, which flows the
// same shape.
const LINE = `absolute inset-0 rounded-[inherit] border border-b-0 bg-background group-focus-visible/tab:border-ring group-data-asking/tab:border-destructive dark:group-focus-visible/tab:border-ring dark:group-data-asking/tab:border-destructive ${LINE_COLOR} before:absolute before:bottom-0 before:-left-2 before:size-2 before:rounded-br-[0.5rem] before:border-r before:border-b before:border-inherit before:shadow-[2px_2px_0_2px_var(--background)] after:absolute after:-right-2 after:bottom-0 after:size-2 after:rounded-bl-[0.5rem] after:border-b after:border-l after:border-inherit after:shadow-[-2px_2px_0_2px_var(--background)]`

// Overlay (one each on left and right) that continues in the line color from where the base curve
// becomes horizontal and fades outward. Same color as LINE, layered over the line below,
// transitioning from the curve color to the color of the line under the bar. Fades out over 14px
// from the end of the curve (7px outside the tab), and does not reach the neighboring tab unless
// spacing is tight. The line is drawn only with borders and the content height is 0, so apply the
// mask to the border-box (with WebKit's default padding-box, the whole thing would be hidden).
const EDGE_FADE =
  "absolute bottom-0 h-px w-3.5 border-t group-focus-visible/tab:border-ring group-data-asking/tab:border-destructive dark:group-focus-visible/tab:border-ring dark:group-data-asking/tab:border-destructive [mask-origin:border-box]"

// Copy without a role (ghost) drawn briefly where a closed tab was.
interface Ghost {
  key: number
  tab: TabBarTab
  // Width of the trigger before closing, and the gap to the neighbor (px).
  width: number
  gap: number
  // IDs of the tabs that were to the right at close time.
  rightIds: string[]
}

// Side of the gap the ghost holds. On closing, if there is a tab to the right its left gap
// disappears, otherwise the closed tab's own left gap.
const ghostSide = (ghost: Ghost) =>
  ghost.rightIds.length > 0 ? "marginRight" : "marginLeft"

// The 2 elements of one tab.
interface Pair {
  trigger: HTMLElement | null
  close: HTMLElement | null
}

// State from press to release. dragging is after grabbing starts (after moving DRAG_THRESHOLD
// horizontally).
interface Press {
  id: string
  pointerId: number
  startX: number
  lastX: number
  dragging: {
    from: number
    to: number
    // Horizontal position of the grabbed point within the tab.
    grab: number
    frame: number
    frameTime: number | null
  } | null
  // Removes the window and strip listeners added until release.
  detach: () => void
}

// WAAPI animations attached to elements (opening, landing after reorder).
const running = new WeakMap<Element, Animation>()

// Whether to animate. Not in environments without WAAPI (jsdom) or with reduced motion.
function canAnimate(): boolean {
  return (
    typeof Element.prototype.animate === "function" &&
    !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  )
}

// Current translateX (px) of a running animation. Call only when canAnimate() (jsdom has no
// DOMMatrixReadOnly).
function runningShift(element: Element): number {
  if (!running.has(element) || typeof DOMMatrixReadOnly !== "function") return 0
  return new DOMMatrixReadOnly(getComputedStyle(element).transform).m41
}

function stopRunning(element: Element) {
  running.get(element)?.cancel()
  running.delete(element)
}

// Moves an element from a position offset horizontally by delta to its current layout.
function slide(element: HTMLElement, delta: number) {
  if (Math.abs(delta) < 0.5 || !canAnimate()) return
  const animation = element.animate(
    [{ transform: `translateX(${delta}px)` }, { transform: "none" }],
    { duration: MOVE_MS, easing: EASE_OUT },
  )
  running.set(element, animation)
  const done = () => {
    if (running.get(element) === animation) running.delete(element)
  }
  animation.finished.then(done, done)
}

// Horizontal tabs at the top of the screen. Placed inside Tabs of ui/tabs. The tablist's children
// are tabs only, because placing other components inside would make arrow keys on them move between
// tabs too. Close buttons, New Tab, and right-end components are placed outside the tablist. The
// tablist is display: contents so the tabs line up in the outer row (flex), and order overlays each
// close button on the right end of its tab. The readonly lock and warning mark are visual only; for
// screen readers the state is conveyed by a description (aria-describedby) without changing the
// heading name. The description elements are also outside the tablist. Tabs can be reordered by
// drag, context menu, and keys and menu (useTabMenu). While dragging, DOM styles and attributes are
// written without changing React state, and onMove is called only once on drop.
export function TabBar({
  tabs,
  activeId,
  onSelect,
  onOpen,
  onClose,
  onMove,
  onOpenInTerminal,
  os,
  children,
}: TabBarProps) {
  const stateId = useId()
  const stripRef = useRef<HTMLDivElement>(null)
  const pairs = useRef(new Map<string, Pair>())
  // Left gap of each tab. The first tab has none.
  const gaps = useRef(new Map<string, HTMLElement>())
  // Surface of the selected tab.
  const surfaceRef = useRef<HTMLSpanElement>(null)
  // svg that draws the line flowing from the previous tab's outline, and the state while flowing
  // (path and currently visible range).
  const flowRef = useRef<SVGSVGElement>(null)
  // Glow layered over the flowing line.
  const glowRef = useRef<SVGSVGElement>(null)
  const flowing = useRef<{
    track: OutlineTrack
    pose: FlowPose
    glow: Glow
    // Tabs whose gray outline or background is visible, and its intensity.
    tones: Map<string, TabTone>
    // Whether the line has arrived and only the afterglow remains.
    landed: boolean
    frame: number
  } | null>(null)
  // Position where the surface starts moving (strip content coordinates). Carried over until after
  // the re-render that adds the ghost.
  const surfaceFrom = useRef<{ left: number; right: number } | null>(null)
  // ID order and selected tab as put on screen.
  const shown = useRef<{ ids: string[]; activeId: string | null }>({
    ids: [],
    activeId: null,
  })
  // Layout of each element (offsetLeft). Used as the pre-move position when reordering by keys and
  // menu.
  const positions = useRef(new Map<HTMLElement, number>())
  // Visual position of each element when dropped by drag. Used for landing in the next reorder.
  const dropped = useRef<Map<HTMLElement, number> | null>(null)
  // Content and width of each tab, to be copied to the ghost on close.
  const snapshots = useRef(new Map<string, Omit<Ghost, "key" | "rightIds">>())
  const [ghosts, setGhosts] = useState<Ghost[]>([])
  const ghostKey = useRef(0)
  const ghostElements = useRef(new Map<number, HTMLElement>())
  const ghostAnimations = useRef(new Map<number, Animation>())
  const press = useRef<Press | null>(null)
  const [announcement, setAnnouncement] = useState("")
  const announceTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // The right-clicked tab.
  const [menuTarget, setMenuTarget] = useState<string | null>(null)
  // Tab position at right-click, and whether focus was inside the strip. Used for focus after the
  // menu closes.
  const menuOpened = useRef({ id: "", index: -1, focusInStrip: false })
  // Tab chosen with Close Tab in the context menu. Closed after the menu finishes closing.
  const pendingClose = useRef<string | null>(null)
  // Likewise, tab chosen with Open in Terminal. If the question bar were shown first, the menu
  // would take back the focus moved there.
  const pendingTerminal = useRef<string | null>(null)
  // Whether it was closed by pointer only (close button pressed with the mouse, middle click). When
  // closed by assistive technology or keyboard, move focus to a tab after closing.
  const closedByPointer = useRef(false)
  // Element that had focus at render time. Used to restore dropped focus after reordering and
  // closing.
  const focusedAtRender =
    typeof document === "undefined" ? null : document.activeElement
  // Visual left and right positions of an element in strip content coordinates (including
  // in-progress motion).
  const edgesOf = (element: HTMLElement) => {
    const strip = stripRef.current
    const base = strip
      ? strip.getBoundingClientRect().left - strip.scrollLeft
      : 0
    const rect = element.getBoundingClientRect()
    return { left: rect.left - base, right: rect.right - base }
  }
  // Surface position at the render where the selected tab changes. The surface is detached with the
  // previous tab, so read it before that.
  const surfaceAtRender =
    activeId !== shown.current.activeId && surfaceRef.current
      ? edgesOf(surfaceRef.current)
      : null
  // Latest props, read from window listeners.
  const latest = useRef({ tabs, activeId, onMove })

  const pairOf = (id: string) => {
    let pair = pairs.current.get(id)
    if (!pair) {
      pair = { trigger: null, close: null }
      pairs.current.set(id, pair)
    }
    return pair
  }
  const pairElements = (id: string) => {
    const pair = pairs.current.get(id)
    return [pair?.trigger, pair?.close].filter(
      (element): element is HTMLElement => element != null,
    )
  }
  const allPairElements = () =>
    latest.current.tabs.flatMap((tab) => pairElements(tab.id))

  // Measures each tab's layout in order. Measured every time, so it holds even if a heading width
  // changes midway.
  const measure = (): Slot[] =>
    latest.current.tabs.map((tab) => {
      const trigger = pairs.current.get(tab.id)?.trigger
      return {
        left: trigger?.offsetLeft ?? 0,
        width: trigger?.offsetWidth ?? 0,
      }
    })

  const rememberPositions = () => {
    positions.current = new Map(
      allPairElements().map((element) => [element, element.offsetLeft]),
    )
  }

  // Adds and removes the mark that fades the edge on the side with more content.
  const markOverflow = () => {
    const strip = stripRef.current
    if (!strip) return
    const toggle = (name: string, on: boolean) =>
      on ? strip.setAttribute(name, "") : strip.removeAttribute(name)
    toggle("data-overflow-start", strip.scrollLeft > 0)
    toggle(
      "data-overflow-end",
      strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1,
    )
  }

  // Scrolls the strip so that the selected tab is within its visible range. Not done while pressing
  // or dragging.
  const reveal = () => {
    const strip = stripRef.current
    const trigger = pairs.current.get(latest.current.activeId)?.trigger
    if (!strip || !trigger || press.current) return
    const left = revealScrollLeft(
      { left: trigger.offsetLeft, width: trigger.offsetWidth },
      strip.scrollLeft,
      strip.clientWidth,
    )
    if (left === null) return
    // jsdom elements have no scrollTo.
    strip.scrollTo?.({ left, behavior: canAnimate() ? "smooth" : "auto" })
  }

  // Removes attributes added by dragging. transform is kept (the caller decides when to remove it).
  const clearDragMarks = () => {
    stripRef.current?.removeAttribute("data-dragging")
    for (const element of allPairElements()) {
      element.removeAttribute("data-lifted")
      element.removeAttribute("data-shifting")
    }
  }

  // Lands each element from the remembered visual position to its current layout. Measures after
  // removing transform.
  const land = (from: Map<HTMLElement, number>) => {
    for (const [element, before] of from) {
      element.style.transform = ""
      if (element.isConnected) slide(element, before - element.offsetLeft)
    }
  }

  // Visual position of each element (strip content coordinates, including transform).
  const visualPositions = () => {
    const strip = stripRef.current
    const base = strip
      ? strip.getBoundingClientRect().left - strip.scrollLeft
      : 0
    return new Map(
      allPairElements().map((element) => [
        element,
        element.getBoundingClientRect().left - base,
      ]),
    )
  }

  // Finishes press-to-release. If dropAt is null, restores to the original place without dropping.
  // If animate is false, removes transform without motion (when the tab order changed during a
  // drag).
  const endPress = (dropAt: "drop" | "cancel", animate = true) => {
    const current = press.current
    if (!current) return
    press.current = null
    current.detach()
    const dragging = current.dragging
    if (!dragging) {
      // Released without grabbing (just a click). Perform the scroll that reveals the selected tab,
      // which was held back while pressing.
      reveal()
      return
    }
    cancelAnimationFrame(dragging.frame)
    const before = visualPositions()
    // Remove attributes before transform, because if a transform transition remains when transform
    // is removed, the CSS transition wins over the landing motion.
    clearDragMarks()
    const strip = stripRef.current
    // jsdom elements have no releasePointerCapture
    if (strip?.hasPointerCapture?.(current.pointerId))
      strip.releasePointerCapture?.(current.pointerId)
    if (!animate) {
      for (const element of before.keys()) element.style.transform = ""
      return
    }
    const to = dropAt === "drop" ? dragging.to : dragging.from
    if (to !== dragging.from) {
      // Land it in the render after the drop (the reordering commit). When no re-render arrives, do
      // it ourselves on the next frame.
      dropped.current = before
      latest.current.onMove(current.id, to)
      requestAnimationFrame(() => {
        if (dropped.current !== before) return
        dropped.current = null
        land(before)
      })
      return
    }
    land(before)
    reveal()
  }

  // Draws the position while the tab is held, derived from the pointer's horizontal position.
  const follow = (clientX: number) => {
    const current = press.current
    const strip = stripRef.current
    const dragging = current?.dragging
    if (!current || !strip || !dragging) return
    const slots = measure()
    const { from, grab } = dragging
    const own = slots[from]
    const last = slots[slots.length - 1]
    const x = clientX - strip.getBoundingClientRect().left + strip.scrollLeft
    const left = clampLeft(
      x - grab,
      slots[0].left,
      last.left + last.width - own.width,
    )
    const to = dropIndex(slots, from, left + own.width / 2)
    dragging.to = to
    latest.current.tabs.forEach((tab, index) => {
      const shift =
        index === from
          ? left - own.left
          : shiftFor(index, from, to, own.width + gapOf(slots))
      for (const element of pairElements(tab.id))
        element.style.transform = shift === 0 ? "" : `translateX(${shift}px)`
    })
  }

  // When the strip overflows and the pointer is near an edge or outside it, scroll the strip and
  // redraw the position.
  const scrollAtEdge = (time: number) => {
    const current = press.current
    const strip = stripRef.current
    const dragging = current?.dragging
    if (!current || !strip || !dragging) return
    const elapsed =
      dragging.frameTime === null ? 0 : (time - dragging.frameTime) / 1000
    dragging.frameTime = time
    if (strip.scrollWidth > strip.clientWidth) {
      const rect = strip.getBoundingClientRect()
      const speed = edgeScrollSpeed(current.lastX, rect.left, rect.right)
      if (speed !== 0) {
        strip.scrollLeft += speed * elapsed
        follow(current.lastX)
      }
    }
    dragging.frame = requestAnimationFrame(scrollAtEdge)
  }

  // Start dragging after a horizontal move of DRAG_THRESHOLD.
  const startDrag = (current: Press) => {
    const strip = stripRef.current
    const from = latest.current.tabs.findIndex((tab) => tab.id === current.id)
    if (!strip || from === -1) return
    // The flowing line is drawn on the strip, so once a tab starts to move, stop it and replace it
    // with the line attached to the tab.
    stopFlow()
    // Stop running animations. A WAAPI transform beats an inline transform, so the tab does not
    // follow unless they are stopped.
    for (const element of allPairElements()) {
      stopRunning(element)
      element.style.pointerEvents = ""
    }
    for (const gap of gaps.current.values()) stopRunning(gap)
    for (const animation of ghostAnimations.current.values()) animation.finish()
    // The strip does not move within the DOM on reorder, so it is the capture target. jsdom
    // elements have no setPointerCapture.
    strip.setPointerCapture?.(current.pointerId)
    strip.setAttribute("data-dragging", "")
    for (const tab of latest.current.tabs)
      for (const element of pairElements(tab.id))
        element.setAttribute(
          tab.id === current.id ? "data-lifted" : "data-shifting",
          "",
        )
    const slots = measure()
    const x =
      current.startX - strip.getBoundingClientRect().left + strip.scrollLeft
    current.dragging = {
      from,
      to: from,
      grab: x - slots[from].left,
      frame: requestAnimationFrame(scrollAtEdge),
      frameTime: null,
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      // Do not pass it on to the Escape handling of panes or confirmation bars.
      event.preventDefault()
      event.stopPropagation()
      endPress("cancel")
    }
    const onBlur = () => endPress("cancel")
    const onLost = () => endPress("cancel")
    window.addEventListener("keydown", onKey, true)
    window.addEventListener("blur", onBlur)
    strip.addEventListener("lostpointercapture", onLost)
    const detach = current.detach
    current.detach = () => {
      detach()
      window.removeEventListener("keydown", onKey, true)
      window.removeEventListener("blur", onBlur)
      strip.removeEventListener("lostpointercapture", onLost)
    }
  }

  const onPointerDown = (id: string, event: ReactPointerEvent) => {
    if (
      event.button !== 0 ||
      event.pointerType === "touch" ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    // If the previous press is still pending because its pointerup never arrived (released outside
    // the window, for example), cancel it before starting.
    endPress("cancel")
    // Select on press. The content of the held tab is visible below.
    // Base UI does nothing on a click on the selected tab, so there is no need to suppress the
    // click after release.
    if (id !== latest.current.activeId) onSelect(id)
    if (latest.current.tabs.length < 2) return
    const onMovePointer = (move: PointerEvent) => {
      const current = press.current
      if (!current || move.pointerId !== current.pointerId) return
      current.lastX = move.clientX
      // If the primary button is up, assume the pointerup never arrived and drop at this position.
      const released = (move.buttons & 1) === 0
      if (!current.dragging) {
        if (released) return endPress("cancel")
        if (Math.abs(move.clientX - current.startX) < DRAG_THRESHOLD) return
        startDrag(current)
      }
      follow(move.clientX)
      if (released) endPress("drop")
    }
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== press.current?.pointerId) return
      if (press.current.dragging) follow(up.clientX)
      endPress("drop")
    }
    const onCancel = (cancel: PointerEvent) => {
      if (cancel.pointerId === press.current?.pointerId) endPress("cancel")
    }
    window.addEventListener("pointermove", onMovePointer)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onCancel)
    press.current = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      lastX: event.clientX,
      dragging: null,
      detach: () => {
        window.removeEventListener("pointermove", onMovePointer)
        window.removeEventListener("pointerup", onUp)
        window.removeEventListener("pointercancel", onCancel)
      },
    }
  }

  // Pressing the middle button and releasing it over the same tab closes the tab. auxclick is not
  // used (it is unverified whether older WebKit fires it).
  const onMouseDown = (id: string, event: ReactMouseEvent) => {
    if (event.button !== 1) return
    // Do not start middle-button autoscroll on Windows.
    event.preventDefault()
    const onUp = (up: MouseEvent) => {
      if (up.button !== 1) return
      window.removeEventListener("mouseup", onUp)
      const target =
        up.target instanceof Element ? up.target.closest("[data-tab-id]") : null
      if (target?.getAttribute("data-tab-id") !== id) return
      closedByPointer.current = true
      onClose(id)
    }
    window.addEventListener("mouseup", onUp)
  }

  // The parts of the tab's surface. null when the tab is closed and detached.
  const surfaceParts = (id: string) => {
    const surface = pairs.current
      .get(id)
      ?.trigger?.querySelector<HTMLElement>("[data-tab-surface]")
    if (!surface) return null
    const part = (name: string) =>
      surface.querySelector<HTMLElement>(`[data-surface="${name}"]`)
    return {
      surface,
      fill: part("fill"),
      line: part("line"),
      fadeBefore: part("fade-before"),
      fadeAfter: part("fade-after"),
    }
  }

  // Put away the flowing line and show the resting line.
  const settleLine = (tones: Map<string, TabTone>) => {
    if (flowRef.current) flowRef.current.style.width = "0"
    for (const id of tones.keys())
      for (const element of Object.values(surfaceParts(id) ?? {}))
        element?.style.removeProperty("opacity")
  }

  // Stop the flowing line and the glow.
  const stopFlow = () => {
    const current = flowing.current
    if (!current) return
    flowing.current = null
    cancelAnimationFrame(current.frame)
    if (glowRef.current) glowRef.current.style.width = "0"
    settleLine(current.tones)
  }

  // Draws one frame of the glow.
  const drawGlow = (track: OutlineTrack, pose: FlowPose, glow: Glow) => {
    const light = glowRef.current
    if (!light) return
    light.style.width = `${track.bumps[track.bumps.length - 1].right + GLOW_OVERHANG}px`
    const paths = light.querySelectorAll("path")
    const parts = [
      ...paintGlow(pose, glow).map((part) => ({ ...part, offset: 0 })),
      ...paintDots(pose, glow),
    ]
    parts.forEach(({ dash, offset, opacity }, index) => {
      const path = paths[index]
      path.setAttribute("d", track.d)
      path.setAttribute("stroke-dasharray", dash)
      path.setAttribute("stroke-dashoffset", offset.toFixed(2))
      path.setAttribute("stroke-opacity", opacity.toFixed(3))
    })
  }

  // Draws one frame of the flowing line, the tab background and the gray outline.
  const drawFlow = (
    track: OutlineTrack,
    pose: FlowPose,
    tones: Map<string, TabTone>,
  ) => {
    const svg = flowRef.current
    if (!svg) return
    const { dashes, feet, fades } = paintOutline(track, pose.range)
    const shownFeet = feet.filter((foot) => foot.opacity > 0)
    // The strip overflows past its right padding, so nothing is drawn beyond OVERHANG.
    let right = track.bumps[track.bumps.length - 1].right
    for (const path of svg.querySelectorAll("[data-outline]")) {
      const id = path.getAttribute("data-outline") ?? ""
      const opacity = tones.get(id)?.outline ?? 0
      const trigger = pairs.current.get(id)?.trigger
      path.setAttribute("stroke-opacity", String(opacity))
      if (opacity === 0 || !trigger) continue
      const bump = { id, ...edgesOf(trigger) }
      right = Math.max(right, bump.right)
      path.setAttribute("d", tabOutline(bump))
    }
    svg.style.width = `${right + OVERHANG}px`
    svg.querySelectorAll("[data-flow]").forEach((path, index) => {
      if (index < OUTLINE_LAYERS) {
        path.setAttribute("d", track.d)
        path.setAttribute("stroke-dasharray", dashes[index])
        return
      }
      const foot = shownFeet[index - OUTLINE_LAYERS]
      path.setAttribute("d", foot?.d ?? "")
      path.setAttribute("stroke-opacity", String(foot?.opacity ?? 0))
    })
    for (const [id, { fill }] of tones) {
      const parts = surfaceParts(id)
      if (!parts) continue
      const fade = fades.find((item) => item.id === id)
      parts.surface.style.opacity = "1"
      if (parts.line) parts.line.style.opacity = "0"
      if (parts.fill) parts.fill.style.opacity = String(fill)
      if (parts.fadeBefore)
        parts.fadeBefore.style.opacity = String(fade?.before ?? 0)
      if (parts.fadeAfter)
        parts.fadeAfter.style.opacity = String(fade?.after ?? 0)
    }
  }

  // Flows the line into the outline of the selected tab and swaps the background in place. from is
  // the previous tab. If it was closed and is gone, draw only on the new tab, from the edge on the
  // side of the removed one (do not trace where the removed tab was). running is a line that was
  // still flowing. Change direction from where it is.
  // to is the position after the tab settles (an opened tab is measured before it expands).
  const flow = (
    to: Bump,
    from: Bump,
    closed: boolean,
    running: {
      track: OutlineTrack
      pose: FlowPose
      glow: Glow
      tones: Map<string, TabTone>
      landed: boolean
    } | null,
  ) => {
    const svg = flowRef.current
    if (!svg || !canAnimate()) return
    // If only the afterglow remains, start from where it stopped. The glow carries over.
    const moving = running?.landed ? null : running
    const bumps = moving
      ? touchedBumps(moving.track, moving.pose.range)
      : closed
        ? []
        : [from]
    const track = outlineTrack([
      ...bumps.filter(
        (bump) => bump.id !== to.id && pairs.current.get(bump.id)?.trigger,
      ),
      to,
    ])
    const goal = restingWindow(track, to.id)
    const edge = from.left > to.left ? goal.end : goal.start
    const start = moving
      ? carryWindow(moving.track, moving.pose.range, track)
      : closed
        ? { start: edge, end: edge, startFade: 0, endFade: 0 }
        : restingWindow(track, from.id)
    // Flow in the same color as the line after it stops (including the focus color and the red of
    // the tab a question is about).
    const line = surfaceParts(to.id)?.line
    if (line) svg.style.stroke = getComputedStyle(line).borderTopColor
    const duration = flowDuration(start, goal)
    // Draw the gray outline on the selected tab before the line reaches it.
    const tones = new Map(moving?.tones)
    if (!closed && !moving) tones.set(from.id, { outline: 1, fill: 1 })
    if (!tones.has(to.id)) tones.set(to.id, { outline: 1, fill: 0 })
    const initial = moving ? carriedVelocity(moving.pose) : null
    const state = {
      track,
      pose: flowPose(
        start,
        goal,
        0,
        duration,
        initial,
        dotLight(running?.glow ?? NO_GLOW),
      ),
      glow: running?.glow ?? NO_GLOW,
      tones,
      landed: false,
      frame: 0,
    }
    // The position and width of tabs change during open and close animations, so redraw the path
    // from the current positions every time to keep the line aligned.
    const draw = (elapsed: number, delta: number) => {
      state.track = outlineTrack(
        track.bumps.flatMap(({ id }) => {
          const trigger = pairs.current.get(id)?.trigger
          return trigger ? [{ id, ...edgesOf(trigger) }] : []
        }),
      )
      state.pose = flowPose(
        carryWindow(track, start, state.track),
        restingWindow(state.track, to.id),
        elapsed / duration,
        duration,
        initial,
        dotLight(state.glow),
      )
      state.glow = nextGlow(state.pose, state.glow, delta)
      drawGlow(state.track, state.pose, state.glow)
      // On arrival, keep only the glow's afterglow and hand the line back to the resting line (so
      // that a border color change during the afterglow is visible immediately).
      if (state.landed) return
      state.tones = new Map(
        Array.from(tones, ([id, tone]) => [
          id,
          toneAt(tone, id === to.id, elapsed / duration),
        ]),
      )
      drawFlow(state.track, state.pose, state.tones)
    }
    let elapsed = 0
    let previous = performance.now()
    const step = (time: number) => {
      const delta = frameStep(elapsed, time - previous, duration)
      elapsed += delta
      previous = time
      if (elapsed >= duration) {
        if (state.glow.level < GLOW_END) return stopFlow()
        // The leading line fades together with the dot, so switch back to the resting line after
        // the dot disappears.
        if (!state.landed && dotLight(state.glow) < GLOW_END) {
          settleLine(state.tones)
          state.landed = true
        }
      }
      draw(elapsed, delta)
      state.frame = requestAnimationFrame(step)
    }
    flowing.current = state
    draw(0, 0)
    state.frame = requestAnimationFrame(step)
  }

  // Moves the selected tab's surface from the position of the previous surface. Used when the tab
  // itself moves into place (the selected tab is closed and its neighbor closes the gap, or a tab
  // is reordered as it is selected). Call it after that animation starts and measure from the
  // position at the start of the movement. Both use the same duration and easing, so the surface
  // stays in place while the neighbor closes the gap.
  const slideSurface = () => {
    const from = surfaceFrom.current
    surfaceFrom.current = null
    const surface = surfaceRef.current
    if (!from || !surface || !canAnimate()) return
    const now = edgesOf(surface)
    const left = from.left - now.left
    const right = now.right - from.right
    if (Math.abs(left) < 0.5 && Math.abs(right) < 0.5) return
    // The width can change too, so animate the left and right edges instead of transform (scaling
    // would distort the corner radius and line thickness).
    // -1px is the -inset-x-px of SURFACE.
    surface.animate(
      [
        { left: `${left - 1}px`, right: `${right - 1}px` },
        { left: "-1px", right: "-1px" },
      ],
      { duration: MOVE_MS, easing: EASE_OUT },
    )
  }

  // Expands the opened tab from width 0.
  const open = (id: string) => {
    const pair = pairs.current.get(id)
    const trigger = pair?.trigger
    if (!trigger) return
    const width = trigger.offsetWidth
    // Scroll the selected tab into view before the animation (widths are small during the
    // animation, so measuring then gives wrong results).
    reveal()
    if (!canAnimate()) return
    const style = getComputedStyle(trigger)
    const grow = trigger.animate(
      [
        {
          maxWidth: "0px",
          minWidth: "0px",
          paddingLeft: "0px",
          paddingRight: "0px",
          borderLeftWidth: "0px",
          borderRightWidth: "0px",
        },
        {
          maxWidth: `${width}px`,
          minWidth: "0px",
          paddingLeft: style.paddingLeft,
          paddingRight: style.paddingRight,
          borderLeftWidth: style.borderLeftWidth,
          borderRightWidth: style.borderRightWidth,
        },
      ],
      { duration: MOVE_MS, easing: EASE_OUT },
    )
    running.set(trigger, grow)
    // The added gap also expands from 0. When a tab is opened at the front, the added gap is the
    // one to the left of the next tab.
    const next = latest.current.tabs[1]
    const gap = gaps.current.get(id) ?? (next && gaps.current.get(next.id))
    if (gap)
      running.set(
        gap,
        gap.animate(
          [
            { width: "0px", minWidth: "0px" },
            { width: `${TAB_GAP}px`, minWidth: `${TAB_GAP_MIN}px` },
          ],
          { duration: MOVE_MS, easing: EASE_OUT },
        ),
      )
    // Fade in only the content. Fading the whole tab would also erase the surface laid inside it,
    // and would create a stacking context that hides the text of tabs the surface passes over.
    trigger
      .querySelector("[data-tab-content]")
      ?.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: MOVE_MS,
        easing: EASE_OUT,
      })
    const close = pair.close
    // While expanding, the new close button overlaps the previous tab's close button, so it is made
    // unclickable and hidden for the first half.
    const fade = close?.animate(
      [{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }],
      { duration: MOVE_MS, easing: EASE_OUT },
    )
    if (close && fade) {
      running.set(close, fade)
      close.style.pointerEvents = "none"
    }
    const settle = (finished: boolean) => () => {
      if (running.get(trigger) === grow) running.delete(trigger)
      if (close && running.get(close) === fade) running.delete(close)
      if (close) close.style.pointerEvents = ""
      if (finished) reveal()
    }
    grow.finished.then(settle(true), settle(false))
  }

  // Adds a ghost of the closed tab. It is drawn again before reaching the screen, so the tabs on
  // the right do not jump. true if added.
  const addGhost = (change: Extract<TabChange, { kind: "closed" }>) => {
    const snapshot = snapshots.current.get(change.id)
    if (!snapshot || !canAnimate()) return false
    ghostKey.current += 1
    const ghost = {
      key: ghostKey.current,
      ...snapshot,
      rightIds: change.rightIds,
    }
    setGhosts((current) => {
      const at = ghostInsertIndex(current, change.id)
      return [...current.slice(0, at), ghost, ...current.slice(at)]
    })
    return true
  }

  const startGhosts = () => {
    for (const ghost of ghosts) {
      const element = ghostElements.current.get(ghost.key)
      if (!element || ghostAnimations.current.has(ghost.key)) continue
      // Keep the final values so that the width does not snap back between the end of the animation
      // and removal. The width includes padding and border (border-box), so unless padding and
      // border are also 0, that much width remains and things jump on removal.
      const style = getComputedStyle(element)
      const side = ghostSide(ghost)
      const shrink = element.animate(
        [
          {
            width: `${ghost.width}px`,
            [side]: `${ghost.gap}px`,
            paddingLeft: style.paddingLeft,
            paddingRight: style.paddingRight,
            borderLeftWidth: style.borderLeftWidth,
            borderRightWidth: style.borderRightWidth,
            opacity: 1,
          },
          {
            width: "0px",
            [side]: "0px",
            paddingLeft: "0px",
            paddingRight: "0px",
            borderLeftWidth: "0px",
            borderRightWidth: "0px",
            opacity: 0,
          },
        ],
        { duration: MOVE_MS, easing: EASE_OUT, fill: "forwards" },
      )
      ghostAnimations.current.set(ghost.key, shrink)
      const remove = () => {
        ghostAnimations.current.delete(ghost.key)
        setGhosts((current) => current.filter((item) => item.key !== ghost.key))
      }
      shrink.finished.then(remove, remove)
    }
  }

  // Landing after a reorder. After a drag and drop, animate from the visual position; after keys or
  // the menu, from the previous layout. The remainder of a running animation is added, so repeated
  // moves from a held key do not jump.
  const landReordered = () => {
    const from = dropped.current
    dropped.current = null
    if (from) {
      land(from)
      return
    }
    for (const element of allPairElements()) {
      const before =
        (positions.current.get(element) ?? element.offsetLeft) +
        (canAnimate() ? runningShift(element) : 0)
      stopRunning(element)
      slide(element, before - element.offsetLeft)
    }
  }

  // After a reorder or a close, restore focus if it fell to body. Do not take focus away from
  // another element.
  const restoreFocus = (change: TabChange | null) => {
    const now = document.activeElement
    if (now !== null && now !== document.body) return
    const before = focusedAtRender
    // There was no focus to begin with
    if (before === null || before === document.body) return
    // React moved the element while reordering, and only the focus was lost
    if (before.isConnected) {
      if (before instanceof HTMLElement) before.focus({ preventScroll: true })
      return
    }
    // When closed by pointer alone, do not move focus to a tab (moving it to a tab after closing
    // with the mouse stops Space-to-pan on the map from working). Focus that was on the close
    // button also moves to a tab unless it came from a pointer press (that is, it was pressed by
    // assistive technology).
    if (closedByPointer.current) return
    const { tabs: current, activeId: active } = latest.current
    const target =
      change?.kind === "closed"
        ? current[Math.min(change.index, current.length - 1)]?.id
        : active
    const trigger = target === undefined ? null : pairs.current.get(target)
    trigger?.trigger?.focus({ preventScroll: true })
  }

  // Remember the layout of each element, and the content and width of each tab to copy into its
  // ghost.
  const remember = () => {
    rememberPositions()
    const { tabs: current } = latest.current
    const gap = gapOf(measure())
    for (const tab of current) {
      const trigger = pairs.current.get(tab.id)?.trigger
      if (trigger)
        snapshots.current.set(tab.id, { tab, gap, width: trigger.offsetWidth })
    }
    for (const id of snapshots.current.keys())
      if (!current.some((tab) => tab.id === id)) snapshots.current.delete(id)
  }

  // Announces the position of the selected tab after a reorder. On repeated moves, only the last
  // position is read.
  const announce = () => {
    clearTimeout(announceTimer.current)
    announceTimer.current = setTimeout(() => {
      const { tabs: current, activeId: active } = latest.current
      const index = current.findIndex((tab) => tab.id === active)
      if (index === -1) return
      setAnnouncement(
        `Moved ${current[index].title} to position ${index + 1} of ${current.length}.`,
      )
    }, ANNOUNCE_MS)
  }

  // On every commit, look at how the order changed and perform the animation, scrolling, focus and
  // announcement one by one.
  useLayoutEffect(() => {
    latest.current = { tabs, activeId, onMove }
    const ids = tabs.map((tab) => tab.id)
    const previous = shown.current
    const change = tabChange(previous.ids, ids)
    const removed = previous.ids.some((id) => !ids.includes(id))
    const changed =
      previous.ids.length !== ids.length ||
      previous.ids.some((id, index) => ids[index] !== id)
    const running = flowing.current
    // When the order changes, the order of the paths changes too, so the flow cannot continue
    const reshuffled = changed && change === null
    if (
      activeId !== previous.activeId ||
      change?.kind === "reordered" ||
      reshuffled
    )
      stopFlow()
    // The position where the selected tab settles, taken before starting the animation
    const settled =
      surfaceAtRender && surfaceRef.current ? edgesOf(surfaceRef.current) : null
    let ghostAdded = false
    // The tabs changed during a drag (Cmd+W, Cmd+T, reorder by key). End without animation.
    if (changed && press.current) endPress("cancel", false)
    if (change?.kind === "reordered") {
      landReordered()
      reveal()
      announce()
    } else if (change?.kind === "opened") {
      // The open animation sets the width to 0 in its first keyframe, so measuring afterwards gives
      // wrong results. Remember before animating.
      remember()
      open(change.id)
    } else {
      if (change?.kind === "closed") ghostAdded = addGhost(change)
      if (activeId !== previous.activeId) reveal()
    }
    if (change?.kind === "reordered" || removed) restoreFocus(change)
    startGhosts()
    markOverflow()
    if (surfaceAtRender && settled) {
      // Move the surface if a neighboring tab takes the same place (the selected tab was closed) or
      // the whole tab moves
      const stays =
        Math.abs(settled.left - surfaceAtRender.left) < TAB_GAP_MIN ||
        (change?.kind === "closed" && change.rightIds[0] === activeId)
      if (stays || change?.kind === "reordered")
        surfaceFrom.current = surfaceAtRender
      else {
        const id = previous.activeId ?? ""
        flow(
          { id: activeId, ...settled },
          { id, ...surfaceAtRender },
          !ids.includes(id),
          reshuffled ? null : running,
        )
      }
    }
    // When a ghost was added, move on the next render, after the ghost has pushed the tabs apart
    if (!ghostAdded) slideSurface()
    // On close and reorder, remember only after the previous values have been used
    if (change?.kind !== "opened") remember()
    closedByPointer.current = false
    shown.current = { ids, activeId }
  })

  // Watch scrolling and size changes of the strip. Vertical wheel input is translated into
  // horizontal scrolling.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the strip element does not change across renders, so attach only once
  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const onScroll = () => markOverflow()
    const onWheel = (event: WheelEvent) => {
      if (
        strip.scrollWidth <= strip.clientWidth ||
        event.ctrlKey ||
        Math.abs(event.deltaY) <= Math.abs(event.deltaX)
      )
        return
      strip.scrollLeft += event.deltaY
      event.preventDefault()
    }
    strip.addEventListener("scroll", onScroll, { passive: true })
    strip.addEventListener("wheel", onWheel, { passive: false })
    // jsdom has no ResizeObserver
    const observer =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            markOverflow()
            if (!press.current?.dragging) rememberPositions()
          })
        : null
    observer?.observe(strip)
    return () => {
      strip.removeEventListener("scroll", onScroll)
      strip.removeEventListener("wheel", onWheel)
      observer?.disconnect()
    }
  }, [])

  // On unmount, leave behind neither the listeners used during a press nor the announcement timer
  useEffect(
    () => () => {
      press.current?.detach()
      press.current = null
      clearTimeout(announceTimer.current)
      if (flowing.current) cancelAnimationFrame(flowing.current.frame)
    },
    [],
  )

  // The tab's description text. The readonly state is followed by the warning and the number of
  // notices. null if there is none of these.
  const descriptionOf = (tab: TabBarTab) => {
    const parts = [
      tab.readOnly === undefined
        ? ""
        : (tab.access ?? (tab.readOnly ? "Read-only" : "Writable")),
      tab.warning ?? "",
      tab.unseen ? plural(tab.unseen, "new notification") : "",
    ].filter(Boolean)
    return parts.length > 0 ? parts.join(", ") : null
  }
  const ids = tabs.map((tab) => tab.id)
  const menuIndex = menuTarget === null ? -1 : ids.indexOf(menuTarget)
  const terminalBlocked = tabs[menuIndex]?.terminalBlocked
  const newTabKey = keyLabel("app.newTab", os)
  const menuKey = (id: KeyId) => {
    const label = keyLabel(id, os)
    return label && <ContextMenuShortcut>{label}</ContextMenuShortcut>
  }
  // The target of a right-click. The menu does not open outside a tab or while a tab is held.
  // If there is a target tab, remember it and whether focus was inside the strip at that time, and
  // return true.
  const openMenuOn = (event: SyntheticEvent) => {
    if (stripRef.current?.hasAttribute("data-dragging")) return false
    const target =
      event.target instanceof Element
        ? event.target.closest("[data-tab-id]")?.getAttribute("data-tab-id")
        : null
    if (!target) return false
    setMenuTarget(target)
    menuOpened.current = {
      id: target,
      index: ids.indexOf(target),
      focusInStrip: stripRef.current?.contains(document.activeElement) ?? false,
    }
    return true
  }

  return (
    // The bottom line is drawn with an inset shadow, not a border. The background of the selected
    // tab covers the line, so the tab becomes one continuous surface with the content below.
    // Shadows disappear in high contrast (forced-colors), so a border keeps the line there.
    <div className="flex h-10 items-center bg-muted/60 pr-1.5 pl-0.5 text-muted-foreground shadow-[inset_0_-1px_0_var(--border)] select-none forced-colors:border-b">
      <ContextMenu
        // When a menu item is pressed, Base UI still keeps focus inside the menu.
        // The bar that asks before closing remembers the focus from before it appeared and restores
        // it on cancel, so close only after the menu has finished closing and focus is back on the
        // tab.
        onClosed={() => {
          const terminal = pendingTerminal.current
          pendingTerminal.current = null
          if (terminal !== null) {
            // Move to the tab first. Otherwise the disappearing menu moves focus afterwards and
            // takes it off the button in the bar.
            pairs.current.get(terminal)?.trigger?.focus({ preventScroll: true })
            onOpenInTerminal(terminal)
          }
          const id = pendingClose.current
          pendingClose.current = null
          if (id === null) return
          if (menuOpened.current.focusInStrip)
            pairs.current.get(id)?.trigger?.focus({ preventScroll: true })
          onClose(id)
        }}
      >
        <ContextMenuTrigger
          ref={stripRef}
          // The left padding is wide enough that the curve at the base of an end tab (7px outside
          // the tab) is not clipped by the strip.
          // The right padding is wide enough for the fading line that continues outside the
          // selected tab (EDGE_FADE, up to 21px outside the tab).
          // If it is too small, the strip overflows only when the last tab is selected, and
          // scrolling to show the selected tab shifts the strip.
          className="relative isolate flex min-w-0 flex-initial items-end self-stretch overflow-x-auto pr-8 pl-2 [mask-image:linear-gradient(to_right,var(--fade-start,black),black_24px,black_calc(100%_-_24px),var(--fade-end,black))] [scrollbar-width:none] data-dragging:cursor-grabbing data-overflow-end:[--fade-end:transparent] data-overflow-start:[--fade-start:transparent] [&::-webkit-scrollbar]:hidden"
          onContextMenuCapture={(event) => {
            if (openMenuOn(event)) return
            // Stopped in the capture phase, so it never reaches the handler that opens the menu
            event.preventDefault()
            event.stopPropagation()
          }}
          // A touch long press opens without going through contextmenu, so touchstart is stopped by
          // the same check
          onTouchStartCapture={(event) => {
            if (!openMenuOn(event)) event.stopPropagation()
          }}
        >
          <TabsList className="contents">
            {tabs.map((tab, index) => (
              <TabsTrigger
                key={tab.id}
                ref={(element) => {
                  pairOf(tab.id).trigger = element
                }}
                value={tab.id}
                data-tab-id={tab.id}
                data-asking={tab.asking ? "" : undefined}
                // The heading is truncated, so hovering shows the full text
                title={tab.fullTitle ?? tab.title}
                aria-describedby={
                  descriptionOf(tab) === null
                    ? undefined
                    : `${stateId}-${tab.id}`
                }
                aria-keyshortcuts={keyText("tab.close")}
                style={{ order: index * 3 }}
                // The background and border of the selected tab are drawn by the surface laid
                // inside (SURFACE). The background and border of ui/tabs are removed.
                // The red border of the tab a question is about also appears on unselected tabs, so
                // it is set on the tab itself too.
                // The focus ring is drawn inside so that the bottom edge of the strip does not clip
                // it.
                // The surface extends outside the tab, so clipping is done by the element wrapping
                // the content, not by the tab itself.
                className={`group/tab h-8 max-w-56 ${tab.mark ? "min-w-44" : "min-w-24"} flex-initial justify-start rounded-b-none border-b-0 pr-7 pl-2.5 focus-visible:ring-inset focus-visible:-outline-offset-1 data-active:bg-transparent data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-transparent data-asking:border-destructive dark:data-asking:border-destructive ${PAIR_MOTION} data-lifted:z-20 data-lifted:data-active:shadow-md`}
                onPointerDown={(event) => onPointerDown(tab.id, event)}
                onMouseDown={(event) => onMouseDown(tab.id, event)}
                onKeyDown={(event) => {
                  // Backspace is not handled (someone pressing it as if in an input would close the
                  // tab). Key repeat is not handled (after a close, focus moves to the tab at the
                  // same position, which would close one tab after another).
                  if (matchesKey("tab.close", event) && !event.repeat)
                    onClose(tab.id)
                }}
              >
                {/* Clip here so that the mark and heading do not spill outside the tab while the
                    width expands from 0 in the open animation. */}
                <span
                  data-tab-content=""
                  className="flex min-w-0 items-center gap-1.5 overflow-hidden"
                >
                  {tab.readOnly === true && (
                    <LockIcon className="size-3.5 shrink-0 text-success" />
                  )}
                  {tab.readOnly === false && (
                    <LockOpenIcon className="size-3.5 shrink-0 text-destructive" />
                  )}
                  {tab.warning && (
                    <WarningIcon className="size-3.5 shrink-0 text-warning" />
                  )}
                  {tab.unseen ? <UnseenCount count={tab.unseen} /> : null}
                  {tab.mark && (
                    <ClusterMark mark={tab.mark} className={TAB_MARK} />
                  )}
                  <span className={tab.mark ? MARKED_TITLE : "truncate"}>
                    {tab.title}
                  </span>
                </span>
                <span
                  ref={tab.id === activeId ? surfaceRef : undefined}
                  data-tab-surface=""
                  aria-hidden="true"
                  className={`${SURFACE} ${tab.id === activeId ? "" : "opacity-0"}`}
                >
                  <span data-surface="fill" className={FILL} />
                  <span data-surface="line" className={LINE} />
                  {/* Has an invisible border of the same thickness, so that the end line
                      positions are measured from inside the border, the same as LINE. */}
                  <span className="absolute inset-0 border border-b-0 border-transparent">
                    <span
                      data-surface="fade-before"
                      className={`${EDGE_FADE} ${LINE_COLOR} -left-5.5 [mask-image:linear-gradient(to_left,black,transparent)]`}
                    />
                    <span
                      data-surface="fade-after"
                      className={`${EDGE_FADE} ${LINE_COLOR} -right-5.5 [mask-image:linear-gradient(to_right,black,transparent)]`}
                    />
                  </span>
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
          {tabs.map((tab, index) => (
            <Button
              key={tab.id}
              ref={(element) => {
                pairOf(tab.id).close = element
              }}
              variant="ghost"
              size="icon-xs"
              // Not a stop for the Tab key (each tab is a single stop). With the keyboard, close
              // with Delete on the tab.
              tabIndex={-1}
              data-tab-id={tab.id}
              data-tab-close=""
              data-active={tab.id === activeId ? "" : undefined}
              className={`relative mr-1 mb-1.5 -ml-6 size-5 shrink-0 ${PAIR_MOTION} data-active:text-foreground data-lifted:z-20`}
              style={{ order: index * 3 + 1 }}
              aria-label={`Close ${tab.title}`}
              onClick={(event) => {
                // detail is 0 when pressed by assistive technology or the keyboard
                closedByPointer.current = event.detail > 0
                onClose(tab.id)
              }}
              onMouseDown={(event) => onMouseDown(tab.id, event)}
            >
              <CloseIcon />
            </Button>
          ))}
          {/* The gaps between tabs. They have a larger shrink factor, so when the strip runs out
              of room they shrink to their minimum width before the tabs do. */}
          {tabs.slice(1).map((tab, index) => (
            <span
              key={tab.id}
              ref={(element) => {
                if (element) gaps.current.set(tab.id, element)
                else gaps.current.delete(tab.id)
              }}
              aria-hidden="true"
              data-tab-gap=""
              style={{
                order: index * 3 + 2,
                width: TAB_GAP,
                minWidth: TAB_GAP_MIN,
                flexShrink: 100000,
              }}
            />
          ))}
          {/* The line that flows when the selected tab changes. Drawn above the background and
              below the text. While not flowing, its width is 0 and it is invisible.
              The gray outline is drawn first, and the line color of the selected tab flows over
              it. */}
          <svg
            ref={flowRef}
            data-tab-flow=""
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-0 -z-10 h-8 w-0 fill-none"
          >
            {tabs.map((tab) => (
              <path
                key={tab.id}
                data-outline={tab.id}
                className="stroke-border"
                strokeOpacity={0}
              />
            ))}
            {Array.from(
              { length: OUTLINE_LAYERS + OUTLINE_FEET },
              (_, layer) => (
                <path
                  // biome-ignore lint/suspicious/noArrayIndexKey: the number and order of the paths never change
                  key={layer}
                  data-flow=""
                  // Behind the line body and the fading segment is the base of the seam. drawFlow
                  // decides its intensity.
                  strokeOpacity={
                    layer < OUTLINE_LAYERS ? layerOpacity(layer) : 0
                  }
                />
              ),
            )}
          </svg>
          {/* The dot of light at the tip of the flowing line, and the light trailing from it.
              Drawn over the line and bleeding into the surroundings. After arrival, it leaves an
              afterglow and disappears.
              In light mode it cannot glow on a white background, and in the text color it looks
              muddy like soot, so it is kept to a faint shadow. */}
          <svg
            ref={glowRef}
            data-tab-glow=""
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-0 -z-10 h-10 w-0 fill-none stroke-current text-foreground/40 [filter:drop-shadow(0_0_3px_currentColor)] dark:text-foreground dark:[filter:drop-shadow(0_0_2px_currentColor)_drop-shadow(0_0_7px_currentColor)]"
          >
            {/* The dot of light extends above the top edge of the tab, so use the full strip
                height (40px) and shift the path down to the tab height. */}
            <g transform="translate(0 8)">
              {Array.from({ length: GLOW_STEPS }, (_, step) => (
                <path
                  // biome-ignore lint/suspicious/noArrayIndexKey: the number and order of the paths never change
                  key={step}
                  strokeOpacity={0}
                />
              ))}
              {GLOW_DOTS.map(({ size }) => (
                <path
                  key={size}
                  strokeWidth={size}
                  strokeLinecap="round"
                  strokeOpacity={0}
                />
              ))}
            </g>
          </svg>
          {ghosts.map((ghost) => (
            <div
              key={ghost.key}
              ref={(element) => {
                if (element) ghostElements.current.set(ghost.key, element)
                else ghostElements.current.delete(ghost.key)
              }}
              aria-hidden
              inert
              data-ghost=""
              style={{
                order: ghostOrder(ghost.rightIds, ids),
                width: ghost.width,
                [ghostSide(ghost)]: ghost.gap,
              }}
              // The previously selected tab also shrinks with the look of an unselected tab. The
              // neighbor is selected in the same render as the close, so giving this one the
              // surface shape would leave two surfaces joined to the content.
              className="pointer-events-none flex h-8 flex-none items-center gap-1.5 overflow-hidden border border-b-0 border-transparent pr-7 pl-2.5 text-sm font-medium whitespace-nowrap text-foreground/60 dark:text-muted-foreground"
            >
              {ghost.tab.readOnly === true && (
                <LockIcon className="size-3.5 shrink-0 text-success" />
              )}
              {ghost.tab.readOnly === false && (
                <LockOpenIcon className="size-3.5 shrink-0 text-destructive" />
              )}
              {ghost.tab.warning && (
                <WarningIcon className="size-3.5 shrink-0 text-warning" />
              )}
              {ghost.tab.unseen ? (
                <UnseenCount count={ghost.tab.unseen} />
              ) : null}
              {ghost.tab.mark && (
                <ClusterMark mark={ghost.tab.mark} className={TAB_MARK} />
              )}
              <span className={ghost.tab.mark ? MARKED_TITLE : "truncate"}>
                {ghost.tab.title}
              </span>
            </div>
          ))}
        </ContextMenuTrigger>
        <ContextMenuContent
          // If focus was inside the strip before opening, return it to that tab (or, if it was
          // closed and is gone, to the tab at the same position).
          // By default, when the element from before opening is detached, focus goes to the
          // unfocusable strip and falls to body.
          // Restore it only while focus is still inside the menu or on body.
          // If it has moved elsewhere (after Close Tab's onClosed returned it to the tab, to a
          // button in the bar that asks before closing, and so on), do not take it.
          finalFocus={() => {
            const { id, index, focusInStrip } = menuOpened.current
            if (!focusInStrip) return null
            const now = document.activeElement
            if (
              now !== null &&
              now !== document.body &&
              now.closest('[data-slot="context-menu-content"]') === null
            )
              return false
            const current = latest.current.tabs
            const target = current.some((item) => item.id === id)
              ? id
              : current[Math.min(index, current.length - 1)]?.id
            return target === undefined
              ? null
              : (pairs.current.get(target)?.trigger ?? null)
          }}
        >
          <ContextMenuItem
            disabled={menuIndex <= 0}
            aria-keyshortcuts={keyText("app.moveTabLeft", os) || undefined}
            onSelect={() => {
              if (menuTarget === null) return
              onSelect(menuTarget)
              onMove(menuTarget, menuIndex - 1)
            }}
          >
            Move Tab Left
            {menuKey("app.moveTabLeft")}
          </ContextMenuItem>
          <ContextMenuItem
            disabled={menuIndex === -1 || menuIndex >= tabs.length - 1}
            aria-keyshortcuts={keyText("app.moveTabRight", os) || undefined}
            onSelect={() => {
              if (menuTarget === null) return
              onSelect(menuTarget)
              onMove(menuTarget, menuIndex + 1)
            }}
          >
            Move Tab Right
            {menuKey("app.moveTabRight")}
          </ContextMenuItem>
          <ContextMenuItem
            disabled={menuIndex === -1 || Boolean(terminalBlocked)}
            className="data-disabled:text-muted-foreground data-disabled:opacity-100"
            onSelect={() => {
              pendingTerminal.current = menuTarget
            }}
          >
            <span className="max-w-64 min-w-0 wrap-anywhere">
              Open in Terminal
              {terminalBlocked && (
                <span className="block text-xs">{terminalBlocked}</span>
              )}
            </span>
          </ContextMenuItem>
          <ContextMenuItem
            disabled={menuIndex === -1}
            aria-keyshortcuts={keyText("app.closeTab", os) || undefined}
            onSelect={() => {
              pendingClose.current = menuTarget
            }}
          >
            Close Tab
            {menuKey("app.closeTab")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <Tooltip content={newTabKey ? `New Tab (${newTabKey})` : "New Tab"}>
        <Button
          variant="ghost"
          size="icon-sm"
          // Align with the vertical center of the tabs (16px from the bottom)
          className="mb-0.5 shrink-0 self-end"
          // Same operation as New Tab in the menu, so it has the same name as in the menu
          aria-label="New Tab"
          aria-keyshortcuts={keyText("app.newTab", os) || undefined}
          onClick={onOpen}
        >
          <PlusIcon />
        </Button>
      </Tooltip>
      {tabs.map((tab) => {
        const description = descriptionOf(tab)
        return (
          description !== null && (
            <span key={tab.id} id={`${stateId}-${tab.id}`} hidden>
              {description}
            </span>
          )
        )
      })}
      <span role="status" className="sr-only">
        {announcement}
      </span>
      {children && (
        <div className="mb-0.5 ml-auto flex shrink-0 items-center self-end pl-2">
          {children}
        </div>
      )}
    </div>
  )
}
