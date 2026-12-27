import type { ColorScheme } from "@/domain/settings"

// What the screen can do to the terminal.
export interface TerminalHandle {
  // Writes output. A UTF-8 byte sequence may be cut mid-character.
  write(data: Uint8Array | string): void
  // Erases what was written and returns to the initial state.
  reset(): void
  focus(): void
  // The current number of columns and rows.
  size(): { cols: number; rows: number }
}

// The terminal copy and paste key bindings. macOS has none because the Edit menu (Cmd+C, Cmd+V)
// receives them.
// linux is Ctrl+Shift+C and Ctrl+Shift+V. windows adds Ctrl+C when there is a selection, and
// Ctrl+V.
export type TerminalClipboardKeys = "linux" | "windows"

// Operations handled by the place where the terminal is currently shown. When the place changes,
// they change to those of the next place.
export interface TerminalPlace {
  // Ctrl+Shift+X was pressed.
  onLeave?: () => void
  // A link written in the output (OSC 8 http and https) was pressed.
  onLink?: (url: string) => void
  // When passed, copies and pastes with that OS's keys.
  clipboard?: {
    keys: TerminalClipboardKeys
    onCopy: (text: string) => void
    // The text to paste. null if unreadable.
    onPaste: () => Promise<string | null>
  }
}

// The terminal body (xterm.js), created after being put on screen.
export interface TerminalRenderer extends TerminalHandle {
  setColorScheme(colorScheme: ColorScheme): void
  dispose(): void
}

// What the body uses. Typed characters and size go to the terminal's owner, other operations to the
// current place.
export interface TerminalWiring {
  onData: (text: string) => void
  onResize: (cols: number, rows: number) => void
  // A bell (BEL) appeared in the output.
  onBell: () => void
  place: () => TerminalPlace
  colorScheme: ColorScheme
}

export type OpenRenderer = (
  // The element for this terminal only, attached to the DOM.
  element: HTMLElement,
  wiring: TerminalWiring,
) => TerminalRenderer

// The terminal screen. It holds output and history and outlives React components. The component
// (Terminal) only places it inside its own frame.
export interface TerminalScreen extends TerminalHandle {
  // Moves its element to host. The body is created once with open when first moved. The return
  // value detaches it (not discarded).
  mount(
    host: HTMLElement,
    place: () => TerminalPlace,
    open: OpenRenderer,
  ): () => void
  setColorScheme(colorScheme: ColorScheme): void
  // Whether the user is viewing it. false when in a hidden tab or the window is not in front.
  isViewed(): boolean
  // Discards output and history.
  dispose(): void
}

const NOWHERE = (): TerminalPlace => ({})

// Creates one terminal. The body is not created until shown on screen, and output arriving
// meanwhile is buffered.
export function createTerminalScreen({
  onData,
  onResize,
  onBell = () => {},
}: Pick<TerminalWiring, "onData" | "onResize"> &
  Partial<Pick<TerminalWiring, "onBell">>): TerminalScreen {
  let element: HTMLElement | null = null
  let renderer: TerminalRenderer | null = null
  let waiting: (Uint8Array | string)[] = []
  let place = NOWHERE
  let colorScheme: ColorScheme = "dark"
  // Focus requested before being shown.
  let wantsFocus = false
  return {
    mount: (host, next, open) => {
      element ??= Object.assign(document.createElement("div"), {
        className: "h-full",
      })
      host.append(element)
      place = next
      renderer ??= open(element, {
        onData,
        onResize,
        onBell,
        place: () => place(),
        colorScheme,
      })
      for (const data of waiting) renderer.write(data)
      waiting = []
      if (wantsFocus) renderer.focus()
      wantsFocus = false
      return () => {
        // If already moved to the next place, do not detach that place's one.
        if (place !== next) return
        place = NOWHERE
        element?.remove()
      }
    },
    write: (data) => {
      if (renderer) renderer.write(data)
      else waiting.push(data)
    },
    reset: () => {
      waiting = []
      renderer?.reset()
    },
    focus: () => {
      if (renderer) renderer.focus()
      else wantsFocus = true
    },
    size: () => renderer?.size() ?? { cols: 80, rows: 24 },
    setColorScheme: (next) => {
      colorScheme = next
      renderer?.setColorScheme(next)
    },
    isViewed: () =>
      element?.isConnected === true &&
      element.clientWidth > 0 &&
      document.visibilityState === "visible" &&
      document.hasFocus(),
    dispose: () => {
      renderer?.dispose()
      element?.remove()
      renderer = null
      element = null
      waiting = []
    },
  }
}
