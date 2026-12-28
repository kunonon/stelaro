import { expect, it } from "vitest"
import { exceptText } from "@/adapter/in/components/key-names"
import { keyLabels, keyText } from "@/adapter/in/components/key-text"
import { appKeyCommand } from "@/adapter/in/hooks/useAppKeys"
import { tabKeyCommand } from "@/adapter/in/hooks/useTabs"
import { terminalKeyAction } from "@/adapter/in/ui/terminal"
import type { TerminalClipboardKeys } from "@/adapter/in/ui/terminal-screen"
import {
  KEYS,
  type KeyExcept,
  type KeyId,
  type KeyOs,
  type KeyPress,
  type KeyStroke,
  matchesKey,
  pressesOf,
} from "@/domain/keys"
import libRs from "../../../../src-tauri/src/lib.rs?raw"

// Whether the key binding table (domain/keys.ts) matches the keys actually received.
// Places that read the table and receive keys (rows, search, Logs search, tab Delete, map) cannot
// drift in keys, so only the places that do not receive (except) are checked here.

const IDS = Object.keys(KEYS) as KeyId[]
const OSES: KeyOs[] = ["macos", "linux", "windows"]

const strokeOf = ({
  key,
  code,
  ctrl,
  meta,
  mod,
  alt,
  shift,
}: KeyPress): KeyStroke => ({
  key,
  code: code ?? (/^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : key),
  ctrlKey: Boolean(ctrl ?? mod),
  metaKey: Boolean(meta),
  altKey: Boolean(alt),
  shiftKey: shift === true,
})

// Keystrokes combining every modifier combination with the keys in the table and with a letter key
// that does not appear.
const ALL_STROKES: KeyStroke[] = [
  ...new Set([
    ..."abcdefghijklmnopqrstuvwxyz",
    ...IDS.flatMap((id) => OSES.flatMap((os) => pressesOf(id, os))).map(
      ({ key }) => key,
    ),
  ]),
].flatMap((key) =>
  Array.from({ length: 16 }, (_, bits) => ({
    ...strokeOf({ key }),
    ctrlKey: (bits & 1) > 0,
    metaKey: (bits & 2) > 0,
    altKey: (bits & 4) > 0,
    shiftKey: (bits & 8) > 0,
  })),
)

it("the excluded places of used keys match the list that has tests pressing them", () => {
  // matchesKey does not look at except. This only compares lists, and nothing is pressed.
  // If it fails, first add to the tests listed here that pressing at that place does nothing, then
  // fix this list.
  const tested: Partial<Record<KeyId, readonly KeyExcept[]>> = {
    // hooks/tests/useTabs.test.ts
    "app.back": ["editor", "terminal"],
    "app.forward": ["editor", "terminal"],
    // tests/App.app-shell.test.tsx
    "app.zoomIn": ["map"],
    "app.zoomOut": ["map"],
    "app.zoomReset": ["map"],
    "app.shortcuts": ["editor", "terminal"],
    // components/tests/TabBar.test.tsx
    "tab.close": ["repeat"],
    // tests/App.search.test.tsx. Both the YAML editor and the terminal are pressed inside the
    // detail pane (dialog).
    "list.search": ["editor", "terminal", "field", "dialog"],
    // components/tests/row-keys.test.tsx
    "row.open": ["repeat"],
    "row.logs": ["repeat"],
    "row.events": ["repeat"],
    "row.yaml": ["repeat"],
    "row.terminal": ["repeat"],
    "row.ports": ["repeat"],
    // tests/App.bulk.test.tsx
    "row.select": ["repeat"],
    // tests/App.row-actions.test.tsx
    "pane.previous": ["editor", "terminal", "field", "menu", "repeat"],
    "pane.next": ["editor", "terminal", "field", "menu", "repeat"],
    // components/tests/LogViewSearch.test.tsx. Enter in the search box moves to the next match.
    "logs.context": ["field", "repeat"],
    // tests/App.map.test.tsx
    "map.zoomIn": ["dialog"],
    "map.zoomOut": ["dialog"],
    "map.zoomReset": ["dialog"],
    "map.fit": ["dialog", "field"],
    // ui/tests/zoom-pane.test.tsx
    "map.pan": ["dialog", "field"],
  }
  const inTable = IDS.filter((id) => KEYS[id].except.length > 0).map((id) => [
    id,
    KEYS[id].except,
  ])
  expect(Object.fromEntries(inTable)).toEqual(tested)
})

it("the macOS menu keys match the app-wide macOS keys in the table", () => {
  const inMenu = [...libRs.matchAll(/item\(\s*[\w"]+,[^;]*?"([^"]*\+[^"]+)"/g)]
    .map(([, accelerator]) => accelerator)
    .map((accelerator) =>
      accelerator
        .split("+")
        .map((part) => (part === "CmdOrCtrl" ? "Meta" : part))
        .sort()
        .join("+"),
    )
    .sort()
  // Keys that the screen receives on every OS (zoom and lists) are not attached to menu items.
  const inTable = IDS.filter(
    (id) => KEYS[id].place === "app" && "macos" in KEYS[id].presses,
  )
    .map((id) => keyText(id, "macos").split("+").sort().join("+"))
    .sort()
  expect(inMenu).toEqual(inTable)
  expect(inMenu).toHaveLength(11)
})

it("receives the app-wide keys on Linux and Windows as in the table, and no others", () => {
  for (const os of ["linux", "windows"] as const)
    for (const stroke of ALL_STROKES) {
      const expected = IDS.find(
        (id) => KEYS[id].place === "app" && matchesKey(id, stroke, os),
      )
      const command = tabKeyCommand(stroke) ?? appKeyCommand(stroke)
      expect(
        command === null ? undefined : `app.${command}`,
        JSON.stringify(stroke),
      ).toBe(expected)
    }
})

it("receives terminal keys as in the table and sends the rest to the shell", () => {
  const ACTION_KEYS: Record<string, KeyId> = {
    leave: "terminal.leave",
    copy: "terminal.copy",
    copyAndClear: "terminal.copy",
    paste: "terminal.paste",
  }
  const actions: [KeyOs, TerminalClipboardKeys | null][] = [
    ["macos", null],
    ["linux", "linux"],
    ["windows", "windows"],
  ]
  for (const [os, clipboard] of actions)
    for (const stroke of ALL_STROKES) {
      const action = terminalKeyAction(stroke, clipboard, true)
      // Menu keys are checked in the test below.
      if (action === "menu") continue
      const expected = IDS.find(
        (id) => KEYS[id].place === "terminal" && matchesKey(id, stroke, os),
      )
      expect(
        action === null ? undefined : ACTION_KEYS[action],
        `${os} ${JSON.stringify(stroke)}`,
      ).toBe(expected)
    }
  // If there is no selected text, Ctrl+C on Windows is sent to the shell.
  const interrupt = strokeOf({ key: "c", ctrl: true })
  expect(terminalKeyAction(interrupt, "windows", false)).toBeNull()
})

it("delivers the macOS tab-moving keys from the terminal to the menu", () => {
  for (const id of ["app.moveTabLeft", "app.moveTabRight"] as const)
    for (const press of pressesOf(id, "macos"))
      expect(terminalKeyAction(strokeOf(press), null, false)).toBe("menu")
})

it("writes keys in the aria-keyshortcuts form, and leaves it empty on an OS without a binding", () => {
  expect(keyText("row.open")).toBe("Enter")
  expect(keyText("row.previousAttention")).toBe("Shift+N")
  expect(keyText("logs.find", "macos")).toBe("Meta+F")
  expect(keyText("logs.find", "linux")).toBe("Control+F")
  expect(keyText("logs.find")).toBe("")
  expect(keyText("map.zoomIn", "macos")).toBe("Meta+=")
  expect(keyText("map.zoomIn", "windows")).toBe("Control+=")
  expect(keyText("terminal.copy", "macos")).toBe("")
})

it("matches the on-screen notation to the OS, and omits keystrokes that only cover layout differences", () => {
  expect(keyLabels("app.goTo", "macos")).toEqual(["⌘P"])
  expect(keyLabels("app.goTo", "linux")).toEqual(["Ctrl+Shift+P"])
  expect(keyLabels("app.back", "windows")).toEqual(["Alt+←"])
  expect(keyLabels("app.zoomIn", "macos")).toEqual(["⌘="])
  expect(keyLabels("app.zoomIn", "linux")).toEqual(["Ctrl+="])
  expect(keyLabels("row.open", "linux")).toEqual(["Enter", "Space"])
  expect(keyLabels("terminal.copy", "windows")).toEqual([
    "Ctrl+Shift+C",
    "Ctrl+C",
  ])
  expect(keyLabels("terminal.copy", "macos")).toEqual([])
})

it("makes the excluded places into a sentence of place names only", () => {
  expect(exceptText(KEYS["app.back"].except)).toBe(
    "Except in the YAML editor or in a terminal",
  )
  expect(exceptText(KEYS["app.zoomIn"].except)).toBe(
    "Except on the Cluster Map",
  )
  expect(exceptText(KEYS["row.logs"].except)).toBe("")
})
