// Where a shortcut key received on document was pressed.
// "dialog" inside a pane (dialog), "field" in a text input, null otherwise.
// An input inside a pane is "dialog" (not affecting the screen behind is decided before typing
// text).
// Telling dialogs apart depends on the drawing library's output, so it is placed in ui/.
export function keyTargetOf(event: KeyboardEvent): "dialog" | "field" | null {
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('[role="dialog"]')) return "dialog"
  if (target?.closest("input, textarea, select, [contenteditable]")) {
    return "field"
  }
  return null
}

// Where among the places that do not receive modifier-key shortcuts the key was pressed. null if
// none. Whether it is not received is decided by except in domain/keys.ts.
export function keyPlaceOf(
  event: Pick<KeyboardEvent, "target">,
): "editor" | "terminal" | "menu" | "field" | null {
  const target = event.target instanceof Element ? event.target : null
  if (!target) return null
  if (target.closest(".monaco-editor")) return "editor"
  if (target.closest(".xterm")) return "terminal"
  // Inside an open menu, or the button of an open menu.
  if (
    target.closest(
      '[role="menu"], [role="listbox"], [aria-haspopup][aria-expanded="true"]',
    )
  )
    return "menu"
  if (
    target.closest(
      'input, textarea, select, [contenteditable], [role="combobox"]',
    )
  ) {
    return "field"
  }
  return null
}

// Whether the key was pressed in the layer (pane) the element is in. false if another pane or menu
// is on top.
// While focus has fallen to body, it reaches if that layer is not hidden behind.
export function reachesLayer(element: Element, event: KeyboardEvent): boolean {
  if (element.closest('[aria-hidden="true"], [inert]')) return false
  if (event.target === document.body) return true
  const layer = element.closest('[role="dialog"]')
  return event.target instanceof Node && Boolean(layer?.contains(event.target))
}

// Whether the key belongs to an IME conversion (committing or canceling it), so the app must not
// use it. WebKit sends the keydown that ends the conversion with isComposing false and keyCode 229,
// so check both.
export const isImeKey = (
  event: Pick<KeyboardEvent, "isComposing" | "keyCode">,
): boolean => event.isComposing || event.keyCode === 229
