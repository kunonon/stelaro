import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"
import type * as React from "react"
import { createContext, useContext, useLayoutEffect, useRef } from "react"
import {
  type SheetEscape,
  SheetEscapeContext,
} from "@/adapter/in/ui/sheet-escape"

// What Sheet passes to SheetContent: whether it is open, and the element for telling where a close
// request came from.
type SheetState = {
  covering: boolean
  popup: React.RefObject<HTMLDivElement | null>
  backdrop: React.RefObject<HTMLDivElement | null>
}
const SheetContext = createContext<SheetState | null>(null)

// A pane shown overlaid from the right of the screen. The parent holds whether it is open.
// The range it covers is decided by container (the whole screen if not specified).
// It is not modal, so that with the pane open, the user can Tab to places not covered (tab bar,
// connection rows, status bar, Operation Log).
// The covered range (the contents of container) is made inert by SheetContent.
// The only close requests accepted are Escape inside the pane (or with focus nowhere) and pressing
// the backdrop.
// It does not close when focus moves outside the pane or on a press outside other than the
// backdrop.
// Even for an accepted request it only calls onClose and does not close by itself,
// so that the parent can decide whether to close when there are unsaved edits.
// It does not close on Escape inside an element with data-captures-escape (the terminal).
// While the content passes something to cancel with useSheetEscape, Escape cancels it instead of
// being a close request.
// Hidden ones (such as questions in unselected tabs) are not canceled, because acting on something
// invisible would look like nothing happens.
// When open becomes false, it slides away to the right and calls onClosed when done (the parent
// keeps drawing it until then).
// While active is false (left open in a hidden tab), close requests are not accepted and the
// covered range is not made inert,
// so that Escape pressed in the front tab does not close it and the front tab's operations are not
// blocked.
function Sheet({
  open,
  active,
  onClose,
  onClosed,
  children,
}: {
  open: boolean
  active: boolean
  onClose: () => void
  onClosed?: () => void
  children: React.ReactNode
}) {
  const popup = useRef<HTMLDivElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  // Whether to accept a close request. Only the accepted ones are listed, and other reasons (such
  // as focus-out) are canceled.
  const accepts = (reason: string, event: Event | undefined) => {
    if (!active) return false
    const target = event?.target
    if (reason === "outside-press") {
      return target != null && target === backdrop.current
    }
    if (reason !== "escape-key") return false
    if (event instanceof KeyboardEvent) {
      // One held press does not both cancel and close.
      if (event.repeat) return false
      // Do not use the Escape that cancels Japanese input conversion.
      // WebKit sets isComposing to false and keyCode to 229 on the keydown that ends the
      // conversion.
      if (event.isComposing || event.keyCode === 229) return false
    }
    // WebKit does not focus a button pressed with the mouse, so after pressing empty space in the
    // status bar and so on it is body.
    if (target === document.body || target === document.documentElement) {
      return true
    }
    if (!(target instanceof Element) || !popup.current?.contains(target)) {
      return false
    }
    // Escape inside the terminal is used by the terminal (vi and shell operations). The pane is not
    // closed.
    return !target.closest("[data-captures-escape]")
  }
  const escapes = useRef<SheetEscape[]>([])
  return (
    <SheetContext value={{ covering: open && active, popup, backdrop }}>
      <SheetPrimitive.Root
        data-slot="sheet"
        open={open}
        modal={false}
        onOpenChange={(next, details) => {
          if (next) return
          if (!accepts(details.reason, details.event)) {
            details.cancel()
            return
          }
          const shown =
            details.reason === "escape-key" &&
            [...escapes.current]
              .reverse()
              .find(({ element }) => !element.current?.closest("[hidden]"))
          if (shown) shown.cancel()
          else onClose()
        }}
        onOpenChangeComplete={(next) => {
          if (!next) onClosed?.()
        }}
      >
        <SheetEscapeContext value={escapes}>{children}</SheetEscapeContext>
      </SheetPrimitive.Root>
    </SheetContext>
  )
}

// inert and aria-hidden applied while open to the contents of container other than the pane and
// elements placed by Base UI.
// Elements Base UI places: Portals, focus guards (spans for moving in and out of the pane with
// Tab), and spans that tie Portals to assistive technology.
// Making the guards inert would make it impossible to Tab back to the pane.
const BASE_UI_PARTS =
  "[data-base-ui-portal], [data-base-ui-focus-guard], [aria-owns]"
// Per container, the number of covering panes and the elements Sheet made inert.
// Even if two panes (detail and add) open in the same container, inert is not removed until both
// close.
const covers = new WeakMap<HTMLElement, { panes: number; marked: Element[] }>()

function cover(container: HTMLElement): () => void {
  let entry = covers.get(container)
  if (!entry) {
    const marked: Element[] = []
    for (const child of container.children) {
      // What was already inert before (set by another component) is not touched when removing.
      if (child.matches(BASE_UI_PARTS) || child.hasAttribute("inert")) continue
      child.setAttribute("inert", "")
      // inert alone does not hide covered content from Testing Library role queries in jsdom.
      child.setAttribute("aria-hidden", "true")
      marked.push(child)
    }
    entry = { panes: 0, marked }
    covers.set(container, entry)
  }
  const current = entry
  current.panes += 1
  return () => {
    current.panes -= 1
    if (current.panes > 0) return
    for (const child of current.marked) {
      child.removeAttribute("inert")
      child.removeAttribute("aria-hidden")
    }
    covers.delete(container)
  }
}

// Find the elements reachable with Tab, in content order.
const FIRST_CONTROL =
  "button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex='0']"

// Put data-sheet-close on the content's close button, and pass tabIndex to the title so that it can
// receive focus.
// Controls that should not get focus right after opening (such as the copy next to the title, which
// would show a tooltip) are wrapped in data-sheet-skip-focus.
function SheetContent({
  className,
  children,
  container,
  returnTo,
  ...props
}: React.ComponentProps<"div"> & {
  // Where to move focus on close. If absent or it returns null, return to the element before
  // opening. If false, move nowhere.
  returnTo?: () => HTMLElement | null | false
  // The element that draws the pane and backdrop. Making that element the reference for fixed
  // (contain: layout and so on) covers only its range.
  container?: React.RefObject<HTMLElement | null>
}) {
  const sheet = useContext(SheetContext)
  const covering = sheet?.covering ?? false
  // While covering, prevent Tab from entering the content behind the backdrop (search box, list
  // rows).
  // Otherwise Enter on an invisible row would open another resource and recreate the pane without
  // asking.
  // Not applied when no container is passed (the whole screen) (no such usage exists now).
  useLayoutEffect(() => {
    if (!covering || !container) return
    let release: (() => void) | null = null
    let cancelled = false
    // Base UI reads the return target on close (such as the list row focused before opening) in a
    // layout effect after drawing the Popup.
    // Applying inert first could make that row lose focus and become unreturnable, so it is applied
    // after the rendering of the same action finishes.
    // The container element is also read then (a container that starts being drawn with the pane is
    // not yet in the ref at the time of this effect).
    queueMicrotask(() => {
      const element = container.current
      if (!cancelled && element) release = cover(element)
    })
    return () => {
      cancelled = true
      release?.()
    }
  }, [covering, container])
  return (
    <SheetPrimitive.Portal data-slot="sheet-portal" container={container}>
      <SheetPrimitive.Backdrop
        ref={sheet?.backdrop}
        data-slot="sheet-overlay"
        // It starts drawing in the open state, so it enters with a CSS animation and exits with
        // data-ending-style.
        // By default, pressing would move focus to a focusable element surrounding the pane (the
        // tab content), and closing would then not return to the element focused before opening.
        // So keep a press from moving focus.
        onMouseDown={(event) => event.preventDefault()}
        className="fixed inset-0 z-50 bg-black/40 transition-opacity duration-200 animate-in fade-in-0 data-ending-style:opacity-0 motion-reduce:animate-none motion-reduce:transition-none"
      />
      <SheetPrimitive.Popup
        ref={sheet?.popup}
        data-slot="sheet-content"
        // Focus right after opening goes to the first control inside. When that is the ×, it goes
        // to the title.
        // Putting it on the × would show its tooltip, and the first Escape would only dismiss the
        // tooltip and not close the pane.
        initialFocus={() => {
          const popup = sheet?.popup.current
          if (!popup) return true
          const controls = [
            ...popup.querySelectorAll<HTMLElement>(FIRST_CONTROL),
          ]
          const first = controls.find(
            (control) => !control.closest("[data-sheet-skip-focus]"),
          )
          if (first?.hasAttribute("data-sheet-close"))
            return popup.querySelector<HTMLElement>("[data-slot=sheet-title]")
          return first === controls[0] ? true : (first ?? true)
        }}
        finalFocus={() => returnTo?.() ?? true}
        // Pressing the pane's background puts focus on the pane itself. It is not an operable
        // component, so WebKit's default blue outline is not shown.
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex h-full w-3/4 flex-col border-l bg-popover bg-clip-padding text-sm text-popover-foreground shadow-lg outline-none transition-transform duration-200 ease-out animate-in slide-in-from-right data-ending-style:translate-x-full motion-reduce:animate-none motion-reduce:transition-none",
          className,
        )}
        {...props}
      >
        {children}
      </SheetPrimitive.Popup>
    </SheetPrimitive.Portal>
  )
}

function SheetTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn(
        "font-heading text-base font-medium text-foreground",
        className,
      )}
      {...props}
    />
  )
}

function SheetDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export { Sheet, SheetContent, SheetDescription, SheetTitle }
