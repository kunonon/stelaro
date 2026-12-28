import { FitAddon } from "@xterm/addon-fit"
import { Terminal as XTerm } from "@xterm/xterm"
import "@xterm/xterm/css/xterm.css"
import { cn } from "cn"
import type * as React from "react"
import { useEffect, useRef } from "react"
import type {
  OpenRenderer,
  TerminalClipboardKeys,
  TerminalPlace,
  TerminalScreen,
} from "@/adapter/in/ui/terminal-screen"
import {
  isCtrlOnly,
  isCtrlShift,
  type KeyStroke,
  keyLetter,
} from "@/domain/keys"
import type { ColorScheme } from "@/domain/settings"

const XTERM_COLORS = {
  dark: {
    background: "#0a0a0a",
    foreground: "#e5e5e5",
    cursor: "#e5e5e5",
    selectionBackground: "#404040",
  },
  light: {
    background: "#ffffff",
    foreground: "#171717",
    cursor: "#171717",
    selectionBackground: "#d4d4d4",
    // xterm's default ANSI white, brightWhite and brightYellow are unreadable on a white
    // background, so these 16 colors are the ones Visual Studio Code used as its default light
    // terminal palette (MIT, Copyright (c) Microsoft Corporation; see THIRD_PARTY_NOTICES.txt).
    black: "#000000",
    red: "#cd3131",
    green: "#00bc00",
    yellow: "#949800",
    blue: "#0451a5",
    magenta: "#bc05bc",
    cyan: "#0598bc",
    white: "#555555",
    brightBlack: "#666666",
    brightRed: "#cd3131",
    brightGreen: "#14ce14",
    brightYellow: "#b5ba00",
    brightBlue: "#0451a5",
    brightMagenta: "#bc05bc",
    brightCyan: "#0598bc",
    brightWhite: "#a5a5a5",
  },
}

// Among terminal keys, those the screen receives instead of sending to the shell. null sends to the
// shell.
// menu is an app menu key (moving tabs with Shift+Cmd+PageUp and PageDown on macOS).
// xterm turns PageUp and PageDown with Shift into history scroll regardless of Cmd and stops the
// default, so
// it is not passed to xterm, and the default is left so it reaches the menu.
export type TerminalKeyAction =
  | "leave"
  | "copy"
  | "copyAndClear"
  | "paste"
  | "menu"

// Decides whether a pressed key becomes an operation outside the terminal.
// Ctrl+Shift+X moves focus out of the terminal (because the shell uses Tab and Escape).
// Ctrl+C on Windows copies only when there is a selection, and with no selection goes to the shell
// as before (stops a command).
export function terminalKeyAction(
  stroke: KeyStroke,
  clipboardKeys: TerminalClipboardKeys | null,
  hasSelection: boolean,
): TerminalKeyAction | null {
  if (
    (stroke.key === "PageUp" || stroke.key === "PageDown") &&
    stroke.metaKey &&
    stroke.shiftKey &&
    !stroke.ctrlKey &&
    !stroke.altKey
  )
    return "menu"
  const letter = keyLetter(stroke)
  if (isCtrlShift(stroke)) {
    if (letter === "x") return "leave"
    if (clipboardKeys === null) return null
    if (letter === "c") return "copy"
    if (letter === "v") return "paste"
    return null
  }
  if (clipboardKeys === "windows" && isCtrlOnly(stroke)) {
    if (letter === "c" && hasSelection) return "copyAndClear"
    if (letter === "v") return "paste"
  }
  return null
}

// Creates xterm and opens it inside element. Columns and rows are decided from the frame size, and
// changes are reported with onResize.
const openXterm: OpenRenderer = (
  element,
  { onData, onResize, onBell, place, colorScheme },
) => {
  const terminal = new XTerm({
    cursorBlink: !window.matchMedia?.("(prefers-reduced-motion: reduce)")
      .matches,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    fontSize: 13,
    // xterm corrects ANSI colors that are hard to read on the background (such as brightYellow on
    // light backgrounds) per character. The same value as the VS Code default.
    minimumContrastRatio: 4.5,
    scrollback: 5000,
    theme: XTERM_COLORS[colorScheme],
    // The default is confirm() and window.open(), which open nothing in Tauri. Only http and https
    // become links.
    linkHandler: { activate: (_event, text) => place().onLink?.(text) },
  })
  let disposed = false
  // For received keys, none of keydown, keypress or keyup is sent to the shell. The operation
  // happens once on keydown, and.
  // the default is stopped so that it does not stack with the webview's default paste and paste
  // twice.
  terminal.attachCustomKeyEventHandler((event) => {
    const { clipboard, onLeave } = place()
    const action = terminalKeyAction(
      event,
      clipboard?.keys ?? null,
      terminal.hasSelection(),
    )
    if (action === null) return true
    // Skip only xterm's handling without stopping the default, and let it arrive as a menu key.
    if (action === "menu") return false
    if (event.type !== "keydown") return false
    event.preventDefault()
    switch (action) {
      case "leave":
        onLeave?.()
        break
      case "copy":
      case "copyAndClear":
        if (terminal.hasSelection()) clipboard?.onCopy(terminal.getSelection())
        if (action === "copyAndClear") terminal.clearSelection()
        break
      case "paste":
        // Bracketed paste is left to xterm. If the terminal is discarded before reading finishes,
        // nothing is pasted.
        void clipboard?.onPaste().then((text) => {
          if (text !== null && !disposed) terminal.paste(text)
        })
        break
    }
    return false
  })
  const fit = new FitAddon()
  terminal.loadAddon(fit)
  terminal.open(element)
  // Fitting while hidden (size 0) would make the column count 0, so do not fit.
  const fitToElement = () => {
    if (element.clientWidth > 0 && element.clientHeight > 0) fit.fit()
  }
  fitToElement()
  terminal.onData(onData)
  terminal.onBell(onBell)
  terminal.onResize(({ cols, rows }) => onResize(cols, rows))
  // Refit here too when moved to another place.
  const observer = new ResizeObserver(fitToElement)
  observer.observe(element)
  return {
    write: (data) => terminal.write(data),
    reset: () => terminal.reset(),
    focus: () => terminal.focus(),
    size: () => ({ cols: terminal.cols, rows: terminal.rows }),
    setColorScheme: (next) => {
      terminal.options.theme = XTERM_COLORS[next]
    },
    dispose: () => {
      disposed = true
      observer.disconnect()
      terminal.dispose()
    },
  }
}

// The frame that holds the terminal. screen is created by the terminal's owner (useTerminals) and
// remains even if the frame is removed.
// Escape is used in the terminal, so it does not close the right pane (Sheet)
// (data-captures-escape).
function Terminal({
  screen,
  onLeave,
  onLink,
  clipboard,
  colorScheme,
  className,
  ...props
}: React.ComponentProps<"div"> &
  TerminalPlace & {
    screen: TerminalScreen
    colorScheme: ColorScheme
  }) {
  const host = useRef<HTMLDivElement>(null)
  const place = useRef<TerminalPlace>({})
  place.current = { onLeave, onLink, clipboard }

  // Decide the color scheme before creating the body.
  useEffect(() => screen.setColorScheme(colorScheme), [screen, colorScheme])
  useEffect(() => {
    if (host.current)
      return screen.mount(host.current, () => place.current, openXterm)
  }, [screen])

  return (
    // FitAddon decides columns and rows without subtracting the parent's padding, so padding goes
    // outside and xterm opens inside without padding.
    <div
      data-captures-escape=""
      className={cn(
        // Makes it clear which one is being typed into even with two terminals shown.
        "flex min-h-0 flex-col overflow-hidden px-2 py-1 focus-within:ring-2 focus-within:ring-ring focus-within:ring-inset",
        className,
      )}
      style={{ background: XTERM_COLORS[colorScheme].background }}
      {...props}
    >
      <div ref={host} className="min-h-0 flex-1 overflow-hidden" />
    </div>
  )
}

export { Terminal }
