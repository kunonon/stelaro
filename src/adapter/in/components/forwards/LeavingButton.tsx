import { type ComponentProps, useRef } from "react"
import { useFocusPanelOnRemoval } from "@/adapter/in/components/overview/focus-panel"
import { Button } from "@/adapter/in/ui/button"

// The section heading can disappear with the whole section along with the last row, so use the
// enclosing panel
const panelOf = (element: HTMLElement) =>
  element.closest<HTMLElement>('[role="tabpanel"], [role="dialog"]')

const TARGETS = {
  row: (element: HTMLElement) => element.closest("li") ?? panelOf(element),
  next: (element: HTMLElement) => {
    const row = element.closest("li")
    return ((row?.nextElementSibling ?? row?.previousElementSibling) ||
      panelOf(element)) as HTMLElement | null
  },
  heading: (element: HTMLElement) =>
    element
      .closest("section")
      ?.querySelector<HTMLElement>(':is(h3, h4)[tabindex="-1"]') ??
    panelOf(element),
}

// A button that is removed when pressed. If it is removed while holding focus, focus has nowhere to
// go and the next Escape also closes the detail pane behind.
// to is where to move it: row is the row that had the button (the row stays), next is the adjacent
// row (the whole row is removed), heading is the section heading (the row is replaced by another).
// If none exists, the enclosing panel.
export function LeavingButton({
  to,
  ...props
}: ComponentProps<typeof Button> & { to: keyof typeof TARGETS }) {
  // The button's ref is used by wrapping components such as DisabledHint, so it is received on an
  // outer element
  const wrapper = useRef<HTMLSpanElement>(null)
  useFocusPanelOnRemoval(wrapper, TARGETS[to])
  return (
    <span ref={wrapper} className="contents">
      <Button {...props} />
    </span>
  )
}
