// Rules for recognizing key combinations. Terminal keys (ui/terminal.tsx) and tab keys
// (hooks/useTabs.ts) use the same rules.

// The values of a keyboard event used for recognition (same names as KeyboardEvent).
export interface KeyStroke {
  key: string
  code: string
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
}

// Returns the pressed letter key as a lowercase Latin letter. Null if not a letter key. Looks at
// event.key (so it works by the letter printed on the key, on AZERTY or Dvorak too). Only on
// layouts where event.key is not a Latin letter (such as Russian) does it look at event.code (the
// physical position).
export function keyLetter({ key, code }: Pick<KeyStroke, "key" | "code">) {
  if (/^[a-z]$/i.test(key)) return key.toLowerCase()
  // A key that is not a single character (Process, Unidentified and so on) means the input method
  // is using it, so it is ignored.
  if ([...key].length !== 1) return null
  const physical = /^Key([A-Z])$/.exec(code)
  return physical ? physical[1].toLowerCase() : null
}

// Whether only Ctrl and Shift are pressed (not Alt or Meta).
export function isCtrlShift(stroke: KeyStroke) {
  return stroke.ctrlKey && stroke.shiftKey && !stroke.altKey && !stroke.metaKey
}

// Whether only Ctrl is pressed (not Shift, Alt or Meta).
export function isCtrlOnly(stroke: KeyStroke) {
  return stroke.ctrlKey && !stroke.shiftKey && !stroke.altKey && !stroke.metaKey
}

// One keystroke. Letter keys are written in lowercase (compared with keyLetter). Modifiers not
// written are required to be unpressed.
export interface KeyPress {
  key: string
  // Keys recognized by physical position (Shift + 1 gives a different key depending on the layout,
  // and WebKitGTK reports the key of Tab pressed with Shift as Unidentified). key is used for
  // display.
  code?: string
  ctrl?: true
  // ⌘ on macOS.
  meta?: true
  // Either Ctrl or ⌘.
  mod?: true
  alt?: true
  // "any" accepts with or without Shift (symbols are typed with Shift on some layouts).
  shift?: true | "any"
  // Accepts whatever modifier keys are pressed.
  anyModifier?: true
  // A keystroke that exists only to absorb layout differences. It is not shown in the key list.
  alias?: true
}

// The OSes that split key assignments (same values as DesktopOs in port).
export type KeyOs = "macos" | "linux" | "windows"

// Where it is accepted. app is the whole window, tab a tab header, list a screen showing a list,
// row a list row, pane the detail pane, logs the Logs tab, editor the YAML editor, terminal the
// terminal, map the Cluster Map.
export type KeyPlace =
  | "app"
  | "tab"
  | "list"
  | "row"
  | "pane"
  | "logs"
  | "editor"
  | "terminal"
  | "map"

// Places within that where it is not accepted. editor is the YAML editor, terminal the terminal,
// field text inputs and selects, menu an open menu, dialog overlaid surfaces such as the detail
// pane, map the Cluster Map (the map uses the same key), repeat auto-repeat from holding a key.
export type KeyExcept =
  | "editor"
  | "terminal"
  | "field"
  | "menu"
  | "dialog"
  | "map"
  | "repeat"

export type KeyId =
  | "app.quit"
  | "app.closeWindow"
  | "app.newTab"
  | "app.closeTab"
  | "app.nextTab"
  | "app.previousTab"
  | "app.moveTabLeft"
  | "app.moveTabRight"
  | "app.back"
  | "app.forward"
  | "app.goTo"
  | "app.zoomIn"
  | "app.zoomOut"
  | "app.zoomReset"
  | "app.shortcuts"
  | "tab.close"
  | "list.search"
  | "row.open"
  | "row.logs"
  | "row.events"
  | "row.yaml"
  | "row.terminal"
  | "row.ports"
  | "row.nextAttention"
  | "row.previousAttention"
  | "row.select"
  | "row.extendUp"
  | "row.extendDown"
  | "row.clearSelection"
  | "pane.previous"
  | "pane.next"
  | "logs.find"
  | "logs.extendUp"
  | "logs.extendDown"
  | "logs.context"
  | "editor.tabFocus"
  | "terminal.leave"
  | "terminal.copy"
  | "terminal.paste"
  | "map.zoomIn"
  | "map.zoomOut"
  | "map.zoomReset"
  | "map.fit"
  | "map.pan"

export interface KeyBinding {
  place: KeyPlace
  // Keys that differ by OS are written per OS. An empty array means it is not assigned on that OS.
  presses: readonly KeyPress[] | Record<KeyOs, readonly KeyPress[]>
  // Where it is not accepted. If absent, it is accepted anywhere in that place.
  except: readonly KeyExcept[]
}

// Assignments that differ between macOS and Linux and Windows.
function byOs(macos: readonly KeyPress[], others: readonly KeyPress[]) {
  return { macos, linux: others, windows: others }
}

const ZOOM_PRESSES = {
  // ; is the same key as + on the JIS layout (when pressed without Shift).
  in: [
    { key: "=", mod: true, shift: "any" },
    { key: "+", mod: true, shift: "any", alias: true },
    { key: ";", mod: true, shift: "any", alias: true },
  ],
  out: [
    { key: "-", mod: true, shift: "any" },
    { key: "_", mod: true, shift: "any", alias: true },
  ],
  reset: [{ key: "0", mod: true, shift: "any" }],
} satisfies Record<string, KeyPress[]>

// The key assignment table. Every key the app defines is written here. Standard component behavior
// (moving through rows and menus with arrows, Enter and Escape in inputs) and the macOS Edit menu
// keys are not written. The macOS tab and window keys are handled by the app menu
// (src-tauri/src/lib.rs). The key list in the UI (components/Shortcuts.tsx) is built from this
// table.
export const KEYS: Record<KeyId, KeyBinding> = {
  "app.quit": {
    place: "app",
    presses: byOs([{ key: "q", meta: true }], []),
    except: [],
  },
  "app.closeWindow": {
    place: "app",
    presses: byOs([{ key: "w", meta: true, shift: true }], []),
    except: [],
  },
  // Letter keys are combined with Shift so as not to take Ctrl+T and Ctrl+W (readline) used in the
  // terminal.
  "app.newTab": {
    place: "app",
    presses: byOs(
      [{ key: "t", meta: true }],
      [{ key: "t", ctrl: true, shift: true }],
    ),
    except: [],
  },
  "app.closeTab": {
    place: "app",
    presses: byOs(
      [{ key: "w", meta: true }],
      [{ key: "w", ctrl: true, shift: true }],
    ),
    except: [],
  },
  "app.nextTab": {
    place: "app",
    presses: byOs(
      [{ key: "]", meta: true, shift: true }],
      [{ key: "Tab", code: "Tab", ctrl: true }],
    ),
    except: [],
  },
  "app.previousTab": {
    place: "app",
    presses: byOs(
      [{ key: "[", meta: true, shift: true }],
      [{ key: "Tab", code: "Tab", ctrl: true, shift: true }],
    ),
    except: [],
  },
  "app.moveTabLeft": {
    place: "app",
    presses: byOs(
      [{ key: "PageUp", meta: true, shift: true }],
      [{ key: "PageUp", ctrl: true, shift: true }],
    ),
    except: [],
  },
  "app.moveTabRight": {
    place: "app",
    presses: byOs(
      [{ key: "PageDown", meta: true, shift: true }],
      [{ key: "PageDown", ctrl: true, shift: true }],
    ),
    except: [],
  },
  "app.back": {
    place: "app",
    presses: byOs(
      [{ key: "[", meta: true }],
      [{ key: "ArrowLeft", alt: true }],
    ),
    except: ["editor", "terminal"],
  },
  "app.forward": {
    place: "app",
    presses: byOs(
      [{ key: "]", meta: true }],
      [{ key: "ArrowRight", alt: true }],
    ),
    except: ["editor", "terminal"],
  },
  "app.goTo": {
    place: "app",
    presses: byOs(
      [{ key: "p", meta: true }],
      [{ key: "p", ctrl: true, shift: true }],
    ),
    except: [],
  },
  "app.zoomIn": {
    place: "app",
    presses: ZOOM_PRESSES.in,
    except: ["map"],
  },
  "app.zoomOut": {
    place: "app",
    presses: ZOOM_PRESSES.out,
    except: ["map"],
  },
  "app.zoomReset": {
    place: "app",
    presses: ZOOM_PRESSES.reset,
    except: ["map"],
  },
  "app.shortcuts": {
    place: "app",
    presses: [{ key: "F1" }],
    except: ["editor", "terminal"],
  },
  // Auto-repeat is not accepted (after closing, focus moves to the tab at the same position,
  // closing one after another).
  "tab.close": {
    place: "tab",
    presses: [{ key: "Delete" }],
    except: ["repeat"],
  },
  "list.search": {
    place: "list",
    presses: [{ key: "/", shift: "any" }],
    except: ["editor", "terminal", "field", "dialog"],
  },
  // Auto-repeat does not open (repeated keys arrive after Enter in the search box moves to a row).
  "row.open": {
    place: "row",
    presses: [{ key: "Enter", anyModifier: true }, { key: " " }],
    except: ["repeat"],
  },
  "row.logs": {
    place: "row",
    presses: [{ key: "l" }],
    except: ["repeat"],
  },
  "row.events": {
    place: "row",
    presses: [{ key: "e" }],
    except: ["repeat"],
  },
  "row.yaml": {
    place: "row",
    presses: [{ key: "y" }],
    except: ["repeat"],
  },
  "row.terminal": {
    place: "row",
    presses: [{ key: "t" }],
    except: ["repeat"],
  },
  "row.ports": {
    place: "row",
    presses: [{ key: "p" }],
    except: ["repeat"],
  },
  "row.nextAttention": {
    place: "row",
    presses: [{ key: "n" }],
    except: [],
  },
  "row.previousAttention": {
    place: "row",
    presses: [{ key: "n", shift: true }],
    except: [],
  },
  // Holding the key does not keep selecting and deselecting.
  "row.select": {
    place: "row",
    presses: [{ key: "x" }],
    except: ["repeat"],
  },
  "row.extendUp": {
    place: "row",
    presses: [{ key: "ArrowUp", shift: true }],
    except: [],
  },
  "row.extendDown": {
    place: "row",
    presses: [{ key: "ArrowDown", shift: true }],
    except: [],
  },
  "row.clearSelection": {
    place: "row",
    presses: [{ key: "Escape" }],
    except: [],
  },
  "pane.previous": {
    place: "pane",
    presses: [{ key: "ArrowUp", alt: true }],
    except: ["editor", "terminal", "field", "menu", "repeat"],
  },
  "pane.next": {
    place: "pane",
    presses: [{ key: "ArrowDown", alt: true }],
    except: ["editor", "terminal", "field", "menu", "repeat"],
  },
  "logs.find": {
    place: "logs",
    presses: byOs([{ key: "f", meta: true }], [{ key: "f", ctrl: true }]),
    except: [],
  },
  // Selects a range of log lines. The same keys as ranges of list rows.
  "logs.extendUp": {
    place: "logs",
    presses: [{ key: "ArrowUp", shift: true }],
    except: [],
  },
  "logs.extendDown": {
    place: "logs",
    presses: [{ key: "ArrowDown", shift: true }],
    except: [],
  },
  // Shows the current line of a filtered log with the lines around it. Pressing again returns to
  // the filter.
  "logs.context": {
    place: "logs",
    presses: [{ key: "Enter" }],
    except: ["field", "repeat"],
  },
  // Monaco handles it. monaco-keys in ui/tests checks that it matches the default assignment.
  "editor.tabFocus": {
    place: "editor",
    presses: byOs(
      [{ key: "m", ctrl: true, shift: true }],
      [{ key: "m", ctrl: true }],
    ),
    except: [],
  },
  // The shell uses Tab and Escape, so there is a separate key to leave the terminal.
  "terminal.leave": {
    place: "terminal",
    presses: [{ key: "x", ctrl: true, shift: true }],
    except: [],
  },
  // Ctrl+C on Windows copies only when text is selected (otherwise it is sent to the shell).
  "terminal.copy": {
    place: "terminal",
    presses: {
      macos: [],
      linux: [{ key: "c", ctrl: true, shift: true }],
      windows: [
        { key: "c", ctrl: true, shift: true },
        { key: "c", ctrl: true },
      ],
    },
    except: [],
  },
  "terminal.paste": {
    place: "terminal",
    presses: {
      macos: [],
      linux: [{ key: "v", ctrl: true, shift: true }],
      windows: [
        { key: "v", ctrl: true, shift: true },
        { key: "v", ctrl: true },
      ],
    },
    except: [],
  },
  "map.zoomIn": {
    place: "map",
    presses: ZOOM_PRESSES.in,
    except: ["dialog"],
  },
  "map.zoomOut": {
    place: "map",
    presses: ZOOM_PRESSES.out,
    except: ["dialog"],
  },
  "map.zoomReset": {
    place: "map",
    presses: ZOOM_PRESSES.reset,
    except: ["dialog"],
  },
  // Shift + 1 also types a character, so it is not accepted in text inputs.
  "map.fit": {
    place: "map",
    presses: [{ key: "1", code: "Digit1", shift: true }],
    except: ["dialog", "field"],
  },
  // Drag while holding to move.
  "map.pan": {
    place: "map",
    presses: [{ key: " ", code: "Space", shift: "any" }],
    except: ["dialog", "field"],
  },
}

// The keystrokes on that OS. Assignments that differ by OS are empty until the OS has been read
// (null).
export function pressesOf(id: KeyId, os: KeyOs | null): readonly KeyPress[] {
  const { presses } = KEYS[id]
  if (!("macos" in presses)) return presses
  return os === null ? [] : presses[os]
}

// Whether the pressed key is the key of that action in the table. The exceptions (except) are not
// checked, so the caller checks them. Pass os for assignments that differ by OS.
export function matchesKey(
  id: KeyId,
  stroke: KeyStroke,
  os: KeyOs | null = null,
): boolean {
  return pressesOf(id, os).some((press) => {
    const pressed = press.code
      ? stroke.code === press.code
      : (/^[a-z]$/.test(press.key) ? keyLetter(stroke) : stroke.key) ===
        press.key
    if (!pressed) return false
    if (press.anyModifier) return true
    return (
      (press.mod
        ? stroke.ctrlKey || stroke.metaKey
        : stroke.ctrlKey === Boolean(press.ctrl) &&
          stroke.metaKey === Boolean(press.meta)) &&
      stroke.altKey === Boolean(press.alt) &&
      (press.shift === "any" || stroke.shiftKey === Boolean(press.shift))
    )
  })
}
